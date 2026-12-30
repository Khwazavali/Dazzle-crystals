/**
 * Import function triggers from their respective submodules:
 *
 * const {onCall} = require("firebase-functions/v2/https");
 * const {onDocumentWritten} = require("firebase-functions/v2/firestore");
 *
 * See a full list of supported triggers at https://firebase.google.com/docs/functions
 */

const { setGlobalOptions } = require("firebase-functions");
const { onRequest } = require("firebase-functions/https");
const Stripe = require("stripe");
const crypto = require("node:crypto");
const { defineSecret } = require("firebase-functions/params");

const stripeSecretKey = defineSecret("STRIPE_SECRET_KEY");
// Secret used to verify Stripe webhook signatures
const stripeWebhookSecret = defineSecret("STRIPE_WEBHOOK_SECRET");
// Maximum duration of a temporary checkout inventory reservation.
const INVENTORY_RESERVATION_SECONDS = 30 * 60;
const logger = require("firebase-functions/logger");

const admin = require("firebase-admin");

admin.initializeApp();

// Only active reservations are eligible for inventory release.
const assertActiveInventoryReservation = (order, attempt) => {
  if (
    order.inventoryStatus !== "reserved" ||
    attempt.inventoryStatus !== "reserved"
  ) {
    throw new Error("Inventory reservation is not active");
  }
};
// Release inventory only when the reservation is still active.
// Must be called inside a Firestore transaction after all reads.
const releaseReservedInventory = (transaction, inventoryItems) => {
  for (const { item, productSnapshot } of inventoryItems) {
    if (!productSnapshot.exists) {
      throw new Error(`Product missing during release: ${item.id}`);
    }

    const product = productSnapshot.data();
    const reservedStock = product.reservedStock ?? 0;

    if (!Number.isSafeInteger(reservedStock) || reservedStock < item.quantity) {
      throw new Error(`Invalid reservation for product: ${item.id}`);
    }

    transaction.update(item.productRef, {
      reservedStock: admin.firestore.FieldValue.increment(-item.quantity),
    });
  }
};

const isInventoryRecoveryRequired = (order) => {
  return (
    order?.inventoryStatus === "reserved" &&
    (order.inventoryReviewReason === "stripe_session_creation_uncertain" ||
      order.inventoryReviewReason === "firestore_session_link_failed" ||
      order.inventoryReviewReason === "stripe_request_tracking_failed")
  );
};

// Retrieve and verify a Stripe Checkout Session during recovery.
// Never trust a session ID without checking its ownership.
const retrieveRecoveryCheckoutSession = async (sessionId, userId, orderId) => {
  if (typeof sessionId !== "string" || !sessionId.startsWith("cs_")) {
    throw new Error("Invalid recovery Checkout Session ID");
  }

  const stripe = new Stripe(stripeSecretKey.value());

  const session = await stripe.checkout.sessions.retrieve(sessionId);

  if (
    session.id !== sessionId ||
    session.mode !== "payment" ||
    session.client_reference_id !== userId ||
    session.metadata?.userId !== userId ||
    session.metadata?.orderId !== orderId
  ) {
    throw new Error("Recovery Checkout Session verification failed");
  }

  return session;
};

// Confirm that a known Stripe Session can no longer accept payment.
// This helper only verifies eligibility; it does not modify inventory.
const verifyRecoverySessionIsUnpaid = async (sessionId, userId, orderId) => {
  const session = await retrieveRecoveryCheckoutSession(
    sessionId,
    userId,
    orderId,
  );

  if (session.status !== "expired" || session.payment_status !== "unpaid") {
    throw new Error(
      "Recovery blocked: Checkout Session is not expired and unpaid",
    );
  }

  return session;
};

// Identify a known Stripe Session that is safe to reconcile.
// This function does not modify Firestore or inventory.
const inspectRecoverableCheckoutSession = async (order, userId, orderId) => {
  if (!isInventoryRecoveryRequired(order)) {
    return {
      recoverable: false,
      reason: "recovery_not_required",
    };
  }

  const sessionId = order.stripeSessionId || order.inventoryReviewSessionId;

  if (typeof sessionId !== "string" || !sessionId.startsWith("cs_")) {
    return {
      recoverable: false,
      reason: "stripe_session_unknown",
    };
  }

  const session = await retrieveRecoveryCheckoutSession(
    sessionId,
    userId,
    orderId,
  );

  if (session.status !== "expired" || session.payment_status !== "unpaid") {
    return {
      recoverable: false,
      reason: "stripe_session_not_expired_and_unpaid",
    };
  }

  return {
    recoverable: true,
    sessionId: session.id,
  };
};

// Verify Stripe expiration before releasing reserved inventory.
// Reuse the recovery verification helper for consistent checks.
const verifyExpiredCheckoutSession = async (sessionId, userId, orderId) => {
  return await verifyRecoverySessionIsUnpaid(sessionId, userId, orderId);
};

const isReleasedCheckout = (attempt, order) => {
  return (
    attempt.inventoryStatus === "released" &&
    order.inventoryStatus === "released" &&
    ((attempt.status === "session_ready" &&
      order.paymentStatus === "pending") ||
      (attempt.status === "expired" && order.paymentStatus === "expired"))
  );
};

// Atomically release inventory for an already verified,
// non-payable checkout session.
const releaseOrderInventory = async (
  userId,
  orderId,
  verifiedRecoverySessionId = null,
) => {
  const db = admin.firestore();

  const orderRef = db
    .collection("users")
    .doc(userId)
    .collection("orders")
    .doc(orderId);

  // Read the order before contacting Stripe.
  const orderBeforeRelease = await orderRef.get();

  if (!orderBeforeRelease.exists) {
    throw new Error("Order not found before inventory release");
  }

  // A duplicate expiration event must not release inventory twice.
  if (orderBeforeRelease.data().inventoryStatus === "released") {
    return "already_released";
  }

  // Uncertain checkout failures need separate Stripe reconciliation.
  // Do not release inventory without proving payment is impossible.
  if (
    isInventoryRecoveryRequired(orderBeforeRelease.data()) &&
    verifiedRecoverySessionId === null
  ) {
    throw new Error(
      "Checkout requires Stripe reconciliation before inventory release",
    );
  }

  const sessionId =
    verifiedRecoverySessionId ?? orderBeforeRelease.data().stripeSessionId;

  // The order must still be awaiting payment.
  if (orderBeforeRelease.data().paymentStatus !== "pending") {
    throw new Error("Order is not awaiting payment");
  }

  // Verify expiration and payment status outside the transaction.
  await verifyExpiredCheckoutSession(sessionId, userId, orderId);

  return db.runTransaction(async (transaction) => {
    const orderSnapshot = await transaction.get(orderRef);

    if (!orderSnapshot.exists) {
      throw new Error("Order not found during inventory release");
    }

    const order = orderSnapshot.data();

    if (order.inventoryStatus === "released") {
      return "already_released";
    }
    // Ensure this is still the exact Stripe Session we verified.
    // The verified Stripe Session must match the latest order record.
    // Normal expiration must not bypass recovery requirements.
    const isNormalSession =
      !isInventoryRecoveryRequired(order) &&
      order.stripeSessionId === sessionId;

    // Recovery is permitted only for the explicitly recorded Session.
    const isRecoverySession =
      verifiedRecoverySessionId !== null &&
      verifiedRecoverySessionId === sessionId &&
      isInventoryRecoveryRequired(order) &&
      order.inventoryReviewReason === "firestore_session_link_failed" &&
      order.inventoryReviewSessionId === sessionId;

    if (!isNormalSession && !isRecoverySession) {
      throw new Error("Stripe Session changed during inventory release");
    }

    // The release workflow must reference a saved Stripe Session.
    // Only a linked or explicitly recorded recovery Session is eligible.
    if (
      typeof sessionId !== "string" ||
      !sessionId.startsWith("cs_") ||
      (!isNormalSession && !isRecoverySession)
    ) {
      throw new Error(
        "Cannot release inventory without a verified Stripe Session",
      );
    }

    const attemptRef = db
      .collection("users")
      .doc(userId)
      .collection("checkoutAttempts")
      .doc(order.checkoutAttemptId);

    const attemptSnapshot = await transaction.get(attemptRef);

    if (!attemptSnapshot.exists) {
      throw new Error("Checkout attempt not found");
    }

    const attempt = attemptSnapshot.data();

    // The reservation must still be active and awaiting payment.
    if (
      order.paymentStatus !== "pending" ||
      order.inventoryStatus !== "reserved" ||
      attempt.status === "completed"
    ) {
      throw new Error(
        "Cannot release inventory for a completed or inactive checkout",
      );
    }

    // A recovery Session must belong to the original checkout attempt.
    if (isRecoverySession) {
      if (
        attempt.status !== "review_required" ||
        attempt.reviewReason !== "firestore_session_link_failed" ||
        attempt.stripeSessionId !== sessionId ||
        attempt.inventoryStatus !== "reserved"
      ) {
        throw new Error(
          "Checkout attempt does not match the verified recovery Session",
        );
      }
    }

    assertActiveInventoryReservation(order, attempt);

    if (
      order.userId !== userId ||
      order.orderId !== orderId ||
      attempt.userId !== userId ||
      attempt.orderId !== orderId ||
      !Array.isArray(order.items) ||
      order.items.length === 0
    ) {
      throw new Error("Inventory release verification failed");
    }

    const inventoryItems = [];

    for (const item of order.items) {
      if (
        typeof item.id !== "string" ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1
      ) {
        throw new Error("Invalid inventory item");
      }

      const productRef = db.collection("products").doc(item.id);
      const productSnapshot = await transaction.get(productRef);

      inventoryItems.push({
        item: { ...item, productRef },
        productSnapshot,
      });
    }

    // All transaction reads are complete.
    releaseReservedInventory(transaction, inventoryItems);

    transaction.update(orderRef, {
      inventoryStatus: "released",
      inventoryReleasedAt: admin.firestore.FieldValue.serverTimestamp(),
      paymentStatus: "expired",
      status: "Expired",
    });

    transaction.update(attemptRef, {
      inventoryStatus: "released",
      inventoryReleasedAt: admin.firestore.FieldValue.serverTimestamp(),
      status: "expired",
    });

    return "released";
  });
};

// For cost control, you can set the maximum number of containers that can be
// running at the same time. This helps mitigate the impact of unexpected
// traffic spikes by instead downgrading performance. This limit is a
// per-function limit. You can override the limit for each function using the
// `maxInstances` option in the function's options, e.g.
// `onRequest({ maxInstances: 5 }, (req, res) => { ... })`.
// NOTE: setGlobalOptions does not apply to functions using the v1 API. V1
// functions should each use functions.runWith({ maxInstances: 10 }) instead.
// In the v1 API, each function can only serve one request per container, so
// this will be the maximum concurrent request count.
setGlobalOptions({ maxInstances: 10 });

// Create and deploy your first functions
// https://firebase.google.com/docs/functions/get-started

// exports.helloWorld = onRequest((request, response) => {
//   logger.info("Hello logs!", {structuredData: true});
//   response.send("Hello from Firebase!");
// });

exports.createCheckoutSession = onRequest(
  {
    secrets: [stripeSecretKey],
    cors: [
      "https://khwazavali.github.io",
      "http://127.0.0.1:5500",
      "http://localhost:5500",
    ],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    // Safety switch: keep checkout disabled until sandbox testing is authorized
    const checkoutReady = true;

    if (!checkoutReady) {
      return res.status(503).json({
        error: "Checkout is not configured yet",
      });
    }

    // Temporary safety guard: do not expose a public checkout endpoint yet.
    // Verify Firebase authentication
    const authHeader = req.headers.authorization || "";

    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Authentication required",
      });
    }

    const idToken = authHeader.substring(7);

    try {
      let decodedToken;

      try {
        decodedToken = await admin.auth().verifyIdToken(idToken);
      } catch (authError) {
        return res.status(401).json({
          error: "Invalid or expired authentication token",
        });
      }

      // Firebase has verified the customer's identity.
      const userId = decodedToken.uid;

      // TEMPORARY: Restrict sandbox checkout to authorized test accounts.
      const sandboxTestUserIds = [
        "2TljKgAsnrhqT4cku3A7SgA9cKO2",
        "wOw1SQFJvQgKN38jQ84Uoo375uC2",
      ];

      if (!sandboxTestUserIds.includes(userId)) {
        return res.status(403).json({
          error: "Checkout is restricted during sandbox testing",
        });
      }

      // Validate the checkout-attempt identifier
      const checkoutAttemptId = req.body?.checkoutAttemptId;

      if (
        typeof checkoutAttemptId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          checkoutAttemptId,
        )
      ) {
        return res.status(400).json({
          error: "Invalid checkout attempt identifier",
        });
      }

      // Read the authenticated customer's Firestore cart
      const cartSnapshot = await admin
        .firestore()
        .collection("users")
        .doc(userId)
        .collection("cart")
        .get();

      if (cartSnapshot.empty) {
        return res.status(400).json({
          error: "Your cart is empty",
        });
      }

      // Use the Firestore document ID as the product identifier.
      // Cart data must not override the document ID.
      const cartItems = cartSnapshot.docs.map((doc) => ({
        ...doc.data(),
        id: doc.id,
      }));

      // Retrieve official product records from Firestore
      const productsSnapshot = await admin
        .firestore()
        .collection("products")
        .get();

      const officialProducts = productsSnapshot.docs.map((doc) => ({
        ...doc.data(),
        firestoreId: doc.id,
      }));

      // Validate cart items against the official product catalog
      const validatedItems = [];

      for (const cartItem of cartItems) {
        const product = officialProducts.find(
          (p) => p.firestoreId === cartItem.id && p.id === cartItem.id,
        );

        if (!product) {
          return res.status(400).json({
            error: "A product in your cart is no longer available",
          });
        }

        // Validate available inventory before checkout.
        // Check inventory after accounting for existing reservations.
        const totalStock = product.stock;
        const reservedStock = product.reservedStock ?? 0;

        if (
          !Number.isSafeInteger(totalStock) ||
          totalStock < 0 ||
          !Number.isSafeInteger(reservedStock) ||
          reservedStock < 0 ||
          reservedStock > totalStock
        ) {
          return res.status(409).json({
            error: `${product.name} has invalid inventory data`,
          });
        }

        // Calculate availability for order information.
        // Existing checkout attempts may already own reserved inventory.
        // New checkout attempts are checked atomically before reserving stock.
        const availableStock = totalStock - reservedStock;

        const price = Number(product.price);
        const priceInCents = Math.round(price * 100);

        // Validate price before creating Stripe line items
        if (
          !Number.isFinite(price) ||
          price <= 0 ||
          !Number.isSafeInteger(priceInCents) ||
          priceInCents < 50 ||
          priceInCents > 99999999 ||
          Math.abs(price * 100 - priceInCents) > 0.000001
        ) {
          return res.status(400).json({
            error: "Invalid product price",
          });
        }

        validatedItems.push({
          id: product.id,
          name: product.name,
          priceInCents: priceInCents,
          quantity: 1,
          stockAtCheckout: availableStock,
          productRef: admin.firestore().collection("products").doc(product.id),
        });
      }

      // Convert validated products into Stripe Checkout line items
      const lineItems = validatedItems.map((item) => ({
        price_data: {
          currency: "usd",
          product_data: {
            name: item.name,
          },
          unit_amount: item.priceInCents,
        },
        quantity: item.quantity,
      }));

      // Add the standard $12 shipping charge
      lineItems.push({
        price_data: {
          currency: "usd",
          product_data: {
            name: "Standard Shipping",
          },
          unit_amount: 1200,
        },
        quantity: 1,
      });

      // Validate shipping ZIP code
      const zip = String(req.body?.shipping?.zip || "").trim();

      if (!/^\d{5}$/.test(zip)) {
        return res.status(400).json({
          error: "Please provide a valid 5-digit ZIP code",
        });
      }

      // Validate required shipping details on the server
      const shipping = req.body?.shipping || {};

      const requiredShippingFields = [
        "name",
        "email",
        "phone",
        "street",
        "city",
        "state",
      ];

      // Maximum allowed length for each shipping field
      const shippingFieldMaxLengths = {
        name: 100,
        email: 254,
        phone: 20,
        street: 200,
        city: 100,
        state: 50,
      };

      for (const field of requiredShippingFields) {
        if (
          typeof shipping[field] !== "string" ||
          shipping[field].trim() === "" ||
          shipping[field].trim().length > shippingFieldMaxLengths[field]
        ) {
          return res.status(400).json({
            error: `Please provide a valid shipping ${field}`,
          });
        }
      }

      // Validate customer email format
      const customerEmail = shipping.email.trim();

      const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      if (!emailPattern.test(customerEmail)) {
        return res.status(400).json({
          error: "Please provide a valid email address",
        });
      }

      // Validate customer phone number
      const customerPhone = shipping.phone.trim();

      if (!/^\d{10}$/.test(customerPhone)) {
        return res.status(400).json({
          error: "Please provide a valid 10-digit phone number",
        });
      }

      // Validate minimum shipping field lengths
      const minimumShippingLengths = {
        name: 2,
        street: 5,
        city: 2,
      };

      for (const [field, minLength] of Object.entries(minimumShippingLengths)) {
        if (shipping[field].trim().length < minLength) {
          return res.status(400).json({
            error: `Please provide a valid shipping ${field}`,
          });
        }
      }

      // Fingerprint the validated cart and shipping details.
      // A retry must use the same checkout information.
      const normalizedShipping = {
        name: shipping.name.trim(),
        email: shipping.email.trim(),
        phone: shipping.phone.trim(),
        street: shipping.street.trim(),
        city: shipping.city.trim(),
        state: shipping.state.trim(),
        zip,
      };

      const fingerprintItems = validatedItems
        .map((item) => ({
          id: item.id,
          priceInCents: item.priceInCents,
          quantity: item.quantity,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const checkoutFingerprint = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            userId,
            shipping: normalizedShipping,
            items: fingerprintItems,
            shippingInCents: 1200,
            currency: "usd",
          }),
        )
        .digest("hex");

      // Calculate order totals using trusted Firestore prices
      const subtotalInCents = validatedItems.reduce(
        (sum, item) => sum + item.priceInCents * item.quantity,
        0,
      );

      const shippingInCents = 1200;

      const totalInCents = subtotalInCents + shippingInCents;

      // Validate the complete order amount before payment
      if (
        !Number.isSafeInteger(subtotalInCents) ||
        !Number.isSafeInteger(totalInCents) ||
        totalInCents <= 0 ||
        totalInCents > 99999999
      ) {
        return res.status(400).json({
          error: "Invalid order total",
        });
      }

      // Prepare Stripe Checkout Session configuration
      const stripe = new Stripe(stripeSecretKey.value());

      // Store checkout attempts under the authenticated customer.
      // The same attempt ID points to the same Firestore document.
      const checkoutAttemptRef = admin
        .firestore()
        .collection("users")
        .doc(userId)
        .collection("checkoutAttempts")
        .doc(checkoutAttemptId);

      // Atomically associate this checkout attempt with one order.
      // Atomically associate this checkout attempt with one order.
      const db = admin.firestore();

      // One server-side checkout coordinator per authenticated customer.
      // This will track the active attempt across navigation and browser tabs.
      const activeCheckoutRef = db
        .collection("users")
        .doc(userId)
        .collection("checkoutState")
        .doc("active");

      // Minimum age before an incomplete checkout claim
      // can be considered for safe orphan recovery.
      const ORPHAN_CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

      const attemptClaim = await db.runTransaction(async (transaction) => {
        const attemptSnapshot = await transaction.get(checkoutAttemptRef);
        const activeCheckoutSnapshot = await transaction.get(activeCheckoutRef);

        // Read the customer's active checkout before creating another attempt.
        const activeCheckout = activeCheckoutSnapshot.exists
          ? activeCheckoutSnapshot.data()
          : null;

        if (attemptSnapshot.exists) {
          const existingAttempt = attemptSnapshot.data();

          // Check whether this claim is old enough for orphan recovery.
          const claimedAtMs = existingAttempt.claimedAt?.toMillis?.();

          const isStaleClaim =
            Number.isFinite(claimedAtMs) &&
            Date.now() - claimedAtMs >= ORPHAN_CLAIM_TIMEOUT_MS;

          // Check for signs that checkout initialization progressed.
          const isOrphanCandidate =
            existingAttempt.userId === userId &&
            existingAttempt.status === "claimed" &&
            isStaleClaim &&
            !existingAttempt.orderCreatedAt &&
            !existingAttempt.inventoryStatus &&
            !existingAttempt.stripeRequestStartedAt &&
            !existingAttempt.stripeSessionId;

          if (
            existingAttempt.userId !== userId ||
            existingAttempt.fingerprint !== checkoutFingerprint ||
            typeof existingAttempt.orderId !== "string" ||
            existingAttempt.orderId.trim() === ""
          ) {
            return {
              outcome: "conflict",
            };
          }

          // Verify whether the potentially orphaned claim has an order.
          let orphanOrderMissing = false;

          if (isOrphanCandidate) {
            const orphanOrderRef = db
              .collection("users")
              .doc(userId)
              .collection("orders")
              .doc(existingAttempt.orderId);

            const orphanOrderSnapshot = await transaction.get(orphanOrderRef);

            orphanOrderMissing = !orphanOrderSnapshot.exists;
          }

          // Verify whether the active coordinator belongs to this attempt.
          const ownsActiveCheckout =
            activeCheckout !== null &&
            activeCheckout.userId === userId &&
            activeCheckout.checkoutAttemptId === checkoutAttemptId &&
            activeCheckout.orderId === existingAttempt.orderId &&
            activeCheckout.fingerprint === checkoutFingerprint;

          // Recover only when no order exists and the coordinator
          // is either absent or belongs to this exact attempt.
          if (
            isOrphanCandidate &&
            orphanOrderMissing &&
            (!activeCheckout || ownsActiveCheckout)
          ) {
            transaction.update(checkoutAttemptRef, {
              status: "failed",
              failureReason: "orphaned_claim",
              failedAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            if (ownsActiveCheckout) {
              transaction.delete(activeCheckoutRef);
            }

            return {
              outcome: "orphan_claim_recovered",
            };
          }

          // Allow safe retries when orphan recovery already completed.
          if (
            existingAttempt.status === "failed" &&
            existingAttempt.failureReason === "orphaned_claim" &&
            !existingAttempt.orderCreatedAt &&
            !existingAttempt.inventoryStatus &&
            !existingAttempt.stripeRequestStartedAt &&
            !existingAttempt.stripeSessionId &&
            !activeCheckout
          ) {
            return {
              outcome: "orphan_claim_recovered",
            };
          }

          // Recognize a completed checkout whose active coordinator
          // has already been removed by the payment webhook.
          if (
            existingAttempt.status === "completed" &&
            existingAttempt.inventoryStatus === "sold" &&
            !activeCheckout
          ) {
            const completedOrderRef = db
              .collection("users")
              .doc(userId)
              .collection("orders")
              .doc(existingAttempt.orderId);

            const completedOrderSnapshot =
              await transaction.get(completedOrderRef);

            const completedOrder = completedOrderSnapshot.exists
              ? completedOrderSnapshot.data()
              : null;

            if (
              completedOrder &&
              completedOrder.userId === userId &&
              completedOrder.orderId === existingAttempt.orderId &&
              completedOrder.checkoutAttemptId === checkoutAttemptId &&
              completedOrder.paymentStatus === "paid" &&
              completedOrder.inventoryStatus === "sold" &&
              typeof existingAttempt.stripeSessionId === "string" &&
              /^cs_(test_|live_)[A-Za-z0-9]+$/.test(
                existingAttempt.stripeSessionId,
              ) &&
              completedOrder.stripeSessionId === existingAttempt.stripeSessionId
            ) {
              return {
                outcome: "completed_attempt_recovered",
              };
            }
          }

          // Never recover a stale attempt after ownership has changed.
          if (
            !activeCheckout ||
            activeCheckout.userId !== userId ||
            activeCheckout.checkoutAttemptId !== checkoutAttemptId ||
            activeCheckout.orderId !== existingAttempt.orderId ||
            activeCheckout.fingerprint !== checkoutFingerprint
          ) {
            return {
              outcome: "active_checkout_invalid",
            };
          }

          // Reuse the verified existing checkout attempt.
          // Never create another order for the same attempt ID.
          return {
            outcome: "existing",
            orderId: existingAttempt.orderId,
            status: existingAttempt.status,
            stripeSessionId: existingAttempt.stripeSessionId ?? null,
          };
        }

        // Another checkout attempt already owns the active checkout.
        // Return its identity so the backend can safely reconcile it.
        if (
          activeCheckout &&
          activeCheckout.checkoutAttemptId !== checkoutAttemptId
        ) {
          if (
            activeCheckout.userId !== userId ||
            typeof activeCheckout.checkoutAttemptId !== "string" ||
            typeof activeCheckout.orderId !== "string" ||
            !activeCheckout.checkoutAttemptId ||
            !activeCheckout.orderId
          ) {
            return {
              outcome: "active_checkout_invalid",
            };
          }

          return {
            outcome: "active_checkout_exists",
            previousCheckoutAttemptId: activeCheckout.checkoutAttemptId,
            previousOrderId: activeCheckout.orderId,
          };
        }

        const newOrderRef = db
          .collection("users")
          .doc(userId)
          .collection("orders")
          .doc();

        transaction.create(checkoutAttemptRef, {
          userId,
          orderId: newOrderRef.id,
          fingerprint: checkoutFingerprint,
          status: "claimed",
          claimedAt: admin.firestore.FieldValue.serverTimestamp(),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        // Claim the customer's active checkout atomically with the attempt.
        transaction.set(activeCheckoutRef, {
          userId,
          checkoutAttemptId,
          orderId: newOrderRef.id,
          fingerprint: checkoutFingerprint,
          status: "claimed",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        return {
          outcome: "created",
          orderId: newOrderRef.id,
        };
      });

      if (attemptClaim.outcome === "orphan_claim_recovered") {
        return res.status(409).json({
          code: "CHECKOUT_PREVIOUS_RELEASED",
          error:
            "Your previous incomplete checkout has been safely cleared. Please click Pay Securely again.",
        });
      }

      if (attemptClaim.outcome === "completed_attempt_recovered") {
        return res.status(409).json({
          code: "CHECKOUT_PREVIOUS_RELEASED",
          error:
            "Your previous checkout was already completed. Please click Pay Securely again to start a new checkout.",
        });
      }

      if (attemptClaim.outcome === "active_checkout_invalid") {
        return res.status(409).json({
          code: "CHECKOUT_RECONCILIATION_REQUIRED",
          error:
            "Your previous checkout could not be verified. Please contact support.",
        });
      }

      if (attemptClaim.outcome === "active_checkout_exists") {
        const previousAttemptRef = db
          .collection("users")
          .doc(userId)
          .collection("checkoutAttempts")
          .doc(attemptClaim.previousCheckoutAttemptId);

        const previousOrderRef = db
          .collection("users")
          .doc(userId)
          .collection("orders")
          .doc(attemptClaim.previousOrderId);

        // Read the previous checkout records before attempting reconciliation.
        const [previousAttemptSnapshot, previousOrderSnapshot] =
          await Promise.all([previousAttemptRef.get(), previousOrderRef.get()]);

        if (!previousAttemptSnapshot.exists) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error: "The previous checkout attempt could not be verified.",
          });
        }

        const previousAttempt = previousAttemptSnapshot.data();

        if (
          previousAttempt.userId !== userId ||
          previousAttempt.orderId !== attemptClaim.previousOrderId ||
          previousAttemptSnapshot.id !== attemptClaim.previousCheckoutAttemptId
        ) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error: "The previous checkout identity could not be verified.",
          });
        }

        // A definitively failed attempt may have no order.
        // Clear its stale active pointer only when no inventory
        // reservation or Stripe Session remains.
        if (previousAttempt.status === "failed") {
          const failedOrder = previousOrderSnapshot.exists
            ? previousOrderSnapshot.data()
            : null;

          const safeFailedAttempt =
            previousAttempt.inventoryStatus !== "reserved" &&
            !previousAttempt.stripeSessionId &&
            (!previousAttempt.stripeRequestStartedAt ||
              previousAttempt.stripeRejectionConfirmed === true) &&
            (!failedOrder ||
              (failedOrder.inventoryStatus !== "reserved" &&
                failedOrder.paymentStatus !== "paid" &&
                !failedOrder.stripeSessionId));

          if (!safeFailedAttempt) {
            return res.status(409).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error:
                "The failed checkout still has payment or inventory records requiring review.",
            });
          }

          const clearedFailedCheckout = await db.runTransaction(
            async (transaction) => {
              const activeSnap = await transaction.get(activeCheckoutRef);
              const attemptSnap = await transaction.get(previousAttemptRef);
              const orderSnap = await transaction.get(previousOrderRef);

              if (!activeSnap.exists) {
                return true;
              }

              if (!attemptSnap.exists) {
                return false;
              }

              const active = activeSnap.data();
              const attempt = attemptSnap.data();
              const order = orderSnap.exists ? orderSnap.data() : null;

              if (
                active.userId !== userId ||
                active.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                active.orderId !== attemptClaim.previousOrderId ||
                attempt.userId !== userId ||
                attempt.orderId !== attemptClaim.previousOrderId ||
                attempt.status !== "failed" ||
                attempt.inventoryStatus === "reserved" ||
                attempt.stripeSessionId ||
                (attempt.stripeRequestStartedAt &&
                  attempt.stripeRejectionConfirmed !== true) ||
                (order &&
                  (order.userId !== userId ||
                    order.orderId !== attemptClaim.previousOrderId ||
                    order.checkoutAttemptId !==
                      attemptClaim.previousCheckoutAttemptId ||
                    order.inventoryStatus === "reserved" ||
                    order.paymentStatus === "paid" ||
                    order.stripeSessionId))
              ) {
                return false;
              }

              // All reads complete. Delete only the matching stale pointer.
              transaction.delete(activeCheckoutRef);

              return true;
            },
          );

          if (!clearedFailedCheckout) {
            return res.status(409).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error:
                "The failed checkout changed during cleanup. Please retry.",
            });
          }

          return res.status(409).json({
            code: "CHECKOUT_PREVIOUS_RELEASED",
            error:
              "Your previous checkout attempt has been cleared. Please click Pay Securely again.",
          });
        }

        // Check whether the previous checkout is an abandoned claim.
        const previousClaimedAtMs = previousAttempt.claimedAt?.toMillis?.();

        const isPreviousOrphanCandidate =
          previousAttempt.status === "claimed" &&
          Number.isFinite(previousClaimedAtMs) &&
          Date.now() - previousClaimedAtMs >= ORPHAN_CLAIM_TIMEOUT_MS &&
          !previousOrderSnapshot.exists &&
          !previousAttempt.orderCreatedAt &&
          !previousAttempt.inventoryStatus &&
          !previousAttempt.stripeRequestStartedAt &&
          !previousAttempt.stripeSessionId;

        if (isPreviousOrphanCandidate) {
          const recoveredPreviousOrphan = await db.runTransaction(
            async (transaction) => {
              const activeSnap = await transaction.get(activeCheckoutRef);
              const attemptSnap = await transaction.get(previousAttemptRef);
              const orderSnap = await transaction.get(previousOrderRef);

              if (
                !activeSnap.exists ||
                !attemptSnap.exists ||
                orderSnap.exists
              ) {
                return false;
              }

              const active = activeSnap.data();
              const attempt = attemptSnap.data();
              const claimedAtMs = attempt.claimedAt?.toMillis?.();

              if (
                active.userId !== userId ||
                active.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                active.orderId !== attemptClaim.previousOrderId ||
                attempt.userId !== userId ||
                attempt.orderId !== attemptClaim.previousOrderId ||
                typeof attempt.fingerprint !== "string" ||
                !attempt.fingerprint ||
                active.fingerprint !== attempt.fingerprint ||
                attempt.status !== "claimed" ||
                !Number.isFinite(claimedAtMs) ||
                Date.now() - claimedAtMs < ORPHAN_CLAIM_TIMEOUT_MS ||
                attempt.orderCreatedAt ||
                attempt.inventoryStatus ||
                attempt.stripeRequestStartedAt ||
                attempt.stripeSessionId
              ) {
                return false;
              }

              transaction.update(previousAttemptRef, {
                status: "failed",
                failureReason: "orphaned_claim",
                failedAt: admin.firestore.FieldValue.serverTimestamp(),
              });

              transaction.delete(activeCheckoutRef);

              return true;
            },
          );

          if (recoveredPreviousOrphan) {
            return res.status(409).json({
              code: "CHECKOUT_PREVIOUS_RELEASED",
              error:
                "Your previous incomplete checkout has been safely cleared. Please click Pay Securely again.",
            });
          }

          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "Your previous checkout state changed during recovery. Please retry.",
          });
        }

        // A claimed attempt may not have created its order yet.
        // Do not interfere with checkout preparation.
        if (
          previousAttempt.status === "claimed" &&
          !previousOrderSnapshot.exists
        ) {
          return res.status(409).json({
            code: "CHECKOUT_ATTEMPT_PROCESSING",
            error:
              "Your previous checkout is still being prepared. Please try again shortly.",
          });
        }

        if (!previousOrderSnapshot.exists) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error: "The previous checkout order could not be verified.",
          });
        }

        const previousOrder = previousOrderSnapshot.data();

        if (
          previousOrder.userId !== userId ||
          previousOrder.orderId !== attemptClaim.previousOrderId ||
          previousOrder.checkoutAttemptId !==
            attemptClaim.previousCheckoutAttemptId
        ) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error: "The previous checkout order does not match its attempt.",
          });
        }

        // Recover a stale active checkout after a successful payment.
        if (previousAttempt.status === "completed") {
          const completedSessionId = previousAttempt.stripeSessionId;

          if (
            previousOrder.paymentStatus !== "paid" ||
            previousOrder.inventoryStatus !== "sold" ||
            previousAttempt.inventoryStatus !== "sold" ||
            typeof completedSessionId !== "string" ||
            !completedSessionId.startsWith("cs_") ||
            previousOrder.stripeSessionId !== completedSessionId
          ) {
            return res.status(409).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error: "Your previous completed checkout could not be verified.",
            });
          }

          try {
            const completedSession = await retrieveRecoveryCheckoutSession(
              completedSessionId,
              userId,
              attemptClaim.previousOrderId,
            );

            if (
              completedSession.status !== "complete" ||
              completedSession.payment_status !== "paid"
            ) {
              return res.status(409).json({
                code: "CHECKOUT_RECONCILIATION_REQUIRED",
                error: "Your previous payment could not be verified.",
              });
            }

            const cleared = await db.runTransaction(async (transaction) => {
              const activeSnap = await transaction.get(activeCheckoutRef);
              const attemptSnap = await transaction.get(previousAttemptRef);
              const orderSnap = await transaction.get(previousOrderRef);

              if (!attemptSnap.exists || !orderSnap.exists) {
                return false;
              }

              const attempt = attemptSnap.data();
              const order = orderSnap.data();

              if (
                attempt.userId !== userId ||
                attempt.orderId !== attemptClaim.previousOrderId ||
                attempt.status !== "completed" ||
                attempt.inventoryStatus !== "sold" ||
                attempt.stripeSessionId !== completedSessionId ||
                order.userId !== userId ||
                order.orderId !== attemptClaim.previousOrderId ||
                order.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                order.paymentStatus !== "paid" ||
                order.inventoryStatus !== "sold" ||
                order.stripeSessionId !== completedSessionId
              ) {
                return false;
              }

              if (!activeSnap.exists) {
                return true;
              }

              const active = activeSnap.data();

              if (
                active.userId !== userId ||
                active.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                active.orderId !== attemptClaim.previousOrderId ||
                active.fingerprint !== attempt.fingerprint
              ) {
                return false;
              }

              transaction.delete(activeCheckoutRef);

              return true;
            });

            if (!cleared) {
              return res.status(409).json({
                code: "CHECKOUT_RECONCILIATION_REQUIRED",
                error: "Checkout state changed during cleanup. Please retry.",
              });
            }

            return res.status(409).json({
              code: "CHECKOUT_PREVIOUS_RELEASED",
              error:
                "Your previous completed checkout has been safely closed. Please click Pay Securely again.",
            });
          } catch (error) {
            console.error("Completed checkout recovery failed:", error);

            return res.status(503).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error:
                "Unable to verify your previous completed checkout. Please try again later.",
            });
          }
        }

        // Never interfere with an attempt whose Stripe request may
        // still be processing or whose outcome requires reconciliation.
        if (
          previousAttempt.status !== "session_ready" &&
          !isReleasedCheckout(previousAttempt, previousOrder)
        ) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "Your previous checkout is not ready for automatic replacement.",
          });
        }

        // The expiration webhook may have already released inventory.
        // Reconcile the stale active pointer without releasing stock twice.
        if (isReleasedCheckout(previousAttempt, previousOrder)) {
          const releasedSessionId = previousAttempt.stripeSessionId;

          if (
            typeof releasedSessionId !== "string" ||
            !releasedSessionId.startsWith("cs_") ||
            previousOrder.stripeSessionId !== releasedSessionId
          ) {
            return res.status(409).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error: "The previous checkout session could not be verified.",
            });
          }

          try {
            // Confirm directly with Stripe before clearing the active pointer.
            await verifyExpiredCheckoutSession(
              releasedSessionId,
              userId,
              attemptClaim.previousOrderId,
            );

            const cleared = await db.runTransaction(async (transaction) => {
              const activeSnap = await transaction.get(activeCheckoutRef);
              const attemptSnap = await transaction.get(previousAttemptRef);
              const orderSnap = await transaction.get(previousOrderRef);

              if (!activeSnap.exists) {
                return true;
              }

              if (!attemptSnap.exists || !orderSnap.exists) {
                return false;
              }

              const active = activeSnap.data();
              const attempt = attemptSnap.data();
              const order = orderSnap.data();

              if (
                active.userId !== userId ||
                active.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                active.orderId !== attemptClaim.previousOrderId ||
                attempt.userId !== userId ||
                attempt.orderId !== attemptClaim.previousOrderId ||
                attempt.stripeSessionId !== releasedSessionId ||
                order.userId !== userId ||
                order.orderId !== attemptClaim.previousOrderId ||
                order.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                order.stripeSessionId !== releasedSessionId ||
                !isReleasedCheckout(attempt, order)
              ) {
                return false;
              }

              // All transaction reads are complete.
              transaction.delete(activeCheckoutRef);
              return true;
            });

            if (!cleared) {
              return res.status(409).json({
                code: "CHECKOUT_RECONCILIATION_REQUIRED",
                error: "Checkout state changed during cleanup. Please retry.",
              });
            }

            return res.status(409).json({
              code: "CHECKOUT_PREVIOUS_RELEASED",
              error:
                "Your previous checkout has expired. Please click Pay Securely again.",
            });
          } catch (error) {
            console.error("Released checkout verification failed:", error);

            return res.status(503).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error:
                "Unable to verify your previous checkout. Please try again later.",
            });
          }
        }

        // Verify that the order and attempt reference the same Stripe Session.
        const previousSessionId = previousAttempt.stripeSessionId;

        if (
          typeof previousSessionId !== "string" ||
          !previousSessionId.startsWith("cs_") ||
          previousOrder.stripeSessionId !== previousSessionId ||
          previousOrder.paymentStatus !== "pending" ||
          previousOrder.inventoryStatus !== "reserved" ||
          previousAttempt.inventoryStatus !== "reserved"
        ) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "The previous checkout's payment or inventory records could not be verified.",
          });
        }

        let previousSession;

        try {
          // Reuse the existing helper that verifies Stripe Session ownership.
          previousSession = await retrieveRecoveryCheckoutSession(
            previousSessionId,
            userId,
            attemptClaim.previousOrderId,
          );
        } catch (stripeError) {
          console.error("Previous checkout verification failed:", stripeError);

          return res.status(503).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "The previous payment session could not be verified. Please try again later.",
          });
        }

        // A completed or paid checkout must never be expired or replaced.
        if (
          previousSession.status === "complete" ||
          previousSession.payment_status !== "unpaid"
        ) {
          return res.status(409).json({
            code: "CHECKOUT_PAYMENT_STATE_CHANGED",
            error:
              "Your previous checkout may have completed. Please check your orders.",
          });
        }

        // Only an open or already-expired, unpaid session is eligible.
        if (!["open", "expired"].includes(previousSession.status)) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error: "The previous checkout is in an unexpected Stripe state.",
          });
        }

        try {
          // Expire an open session before releasing its inventory.
          // Stripe may reject expiration if payment completed concurrently.
          if (previousSession.status === "open") {
            try {
              await stripe.checkout.sessions.expire(previousSessionId);
            } catch (expireError) {
              console.warn(
                "Previous checkout expiration needs verification:",
                expireError,
              );
            }
          }

          // Retrieve the latest Stripe state, even if expiration failed.
          // Never assume a failed expiration request means the session expired.
          const verifiedSession = await retrieveRecoveryCheckoutSession(
            previousSessionId,
            userId,
            attemptClaim.previousOrderId,
          );

          if (
            verifiedSession.status !== "expired" ||
            verifiedSession.payment_status !== "unpaid"
          ) {
            return res.status(409).json({
              code: "CHECKOUT_PAYMENT_STATE_CHANGED",
              error:
                "Your previous payment session is not confirmed expired and unpaid. Please check your orders.",
            });
          }

          // This existing helper verifies Stripe again and releases
          // inventory atomically. Duplicate releases are handled safely.
          await releaseOrderInventory(userId, attemptClaim.previousOrderId);

          // Clear the active checkout only after inventory release
          // has been confirmed and the old records are rechecked.
          const activeCheckoutCleared = await db.runTransaction(
            async (transaction) => {
              const activeSnapshot = await transaction.get(activeCheckoutRef);
              const latestAttemptSnapshot =
                await transaction.get(previousAttemptRef);
              const latestOrderSnapshot =
                await transaction.get(previousOrderRef);

              // Another request may have changed the active checkout.
              // Never delete a newer checkout's active record.
              if (!activeSnapshot.exists) {
                return true;
              }

              const active = activeSnapshot.data();

              if (
                active.userId !== userId ||
                active.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                active.orderId !== attemptClaim.previousOrderId
              ) {
                return false;
              }

              if (
                !latestAttemptSnapshot.exists ||
                !latestOrderSnapshot.exists
              ) {
                return false;
              }

              const latestAttempt = latestAttemptSnapshot.data();
              const latestOrder = latestOrderSnapshot.data();

              // Stripe expiration and inventory release must have
              // completed before this active record can be removed.
              if (
                latestAttempt.userId !== userId ||
                latestAttempt.orderId !== attemptClaim.previousOrderId ||
                latestAttempt.stripeSessionId !== previousSessionId ||
                latestOrder.userId !== userId ||
                latestOrder.orderId !== attemptClaim.previousOrderId ||
                latestOrder.checkoutAttemptId !==
                  attemptClaim.previousCheckoutAttemptId ||
                latestOrder.stripeSessionId !== previousSessionId ||
                !isReleasedCheckout(latestAttempt, latestOrder)
              ) {
                return false;
              }

              // All reads are complete. Delete only the verified old pointer.
              transaction.delete(activeCheckoutRef);

              return true;
            },
          );

          if (!activeCheckoutCleared) {
            return res.status(409).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error:
                "Your checkout state changed during cleanup. Please try again.",
            });
          }

          return res.status(409).json({
            code: "CHECKOUT_PREVIOUS_RELEASED",
            error:
              "Your previous checkout has been safely closed. Please click Pay Securely again to start a new checkout.",
          });
        } catch (reconciliationError) {
          console.error(
            "Previous checkout reconciliation failed:",
            reconciliationError,
          );

          return res.status(503).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "Your previous checkout could not be safely closed. Please try again later.",
          });
        }
      }

      if (attemptClaim.outcome === "conflict") {
        return res.status(409).json({
          code: "CHECKOUT_ATTEMPT_CONFLICT",
          error:
            "Checkout details changed. Please start a new checkout attempt.",
        });
      }

      // Existing checkout attempts must not create duplicate Stripe sessions.
      // Resume only previously verified, open, unpaid Stripe sessions.
      if (attemptClaim.outcome === "existing") {
        const existingOrderRef = db
          .collection("users")
          .doc(userId)
          .collection("orders")
          .doc(attemptClaim.orderId);

        // A definitively failed attempt must not remain stuck in processing.
        if (attemptClaim.status === "failed") {
          return res.status(409).json({
            code: "CHECKOUT_ATTEMPT_FAILED",
            error:
              "This checkout attempt could not be completed. Please try again.",
          });
        }

        // The first checkout request may still be preparing the order.
        // Do not create another Stripe session while it is processing.
        if (attemptClaim.status === "claimed") {
          return res.status(409).json({
            code: "CHECKOUT_ATTEMPT_PROCESSING",
            error:
              "Your checkout is still being prepared. Please wait before trying again.",
          });
        }

        // An uncertain Stripe or Firestore failure requires manual review.
        // Do not automatically retry or create another Stripe session.
        if (attemptClaim.status === "review_required") {
          return res.status(409).json({
            code: "CHECKOUT_REVIEW_REQUIRED",
            error:
              "This checkout requires verification. Please contact support before trying again.",
          });
        }

        // A completed checkout must never be reopened or charged again.
        if (attemptClaim.status === "completed") {
          return res.status(409).json({
            code: "CHECKOUT_ALREADY_COMPLETED",
            error:
              "This checkout has already been completed. Please check your orders.",
          });
        }

        const existingOrderSnapshot = await existingOrderRef.get();

        if (!existingOrderSnapshot.exists) {
          return res.status(409).json({
            error: "Existing checkout order not found. Please contact support.",
          });
        }

        const existingOrder = existingOrderSnapshot.data();

        console.log("CHECKOUT_RESUME_DEBUG", {
          userIdMatches: existingOrder.userId === userId,

          orderIdMatches: existingOrder.orderId === attemptClaim.orderId,

          checkoutAttemptIdMatches:
            existingOrder.checkoutAttemptId === checkoutAttemptId,

          paymentStatus: existingOrder.paymentStatus,

          attemptStatus: attemptClaim.status,

          stripeSessionIdIsString:
            typeof attemptClaim.stripeSessionId === "string",

          stripeSessionIdsMatch:
            existingOrder.stripeSessionId === attemptClaim.stripeSessionId,
        });

        if (
          existingOrder.userId !== userId ||
          existingOrder.orderId !== attemptClaim.orderId ||
          existingOrder.checkoutAttemptId !== checkoutAttemptId ||
          !(
            (existingOrder.paymentStatus === "pending" &&
              attemptClaim.status === "session_ready") ||
            (existingOrder.paymentStatus === "expired" &&
              attemptClaim.status === "expired" &&
              existingOrder.inventoryStatus === "released")
          ) ||
          typeof attemptClaim.stripeSessionId !== "string" ||
          existingOrder.stripeSessionId !== attemptClaim.stripeSessionId
        ) {
          return res.status(409).json({
            error:
              "Existing checkout cannot be resumed. Please contact support.",
          });
        }

        // Firestore verification passed.
        // Stripe session verification will be added next.
        // Firestore verification passed.
        // Retrieve the existing session without creating a new one.
        let existingSession;

        try {
          existingSession = await stripe.checkout.sessions.retrieve(
            attemptClaim.stripeSessionId,
          );
        } catch (stripeError) {
          console.error(
            "Failed to retrieve existing Stripe Checkout Session:",
            stripeError,
          );

          return res.status(503).json({
            error:
              "Existing checkout could not be verified. Please contact support.",
          });
        }

        // Verify the session belongs to this customer and order,
        // has the expected amount, and is still open and unpaid.
        if (
          existingSession.id !== attemptClaim.stripeSessionId ||
          existingSession.client_reference_id !== userId ||
          existingSession.metadata?.userId !== userId ||
          existingSession.metadata?.orderId !== attemptClaim.orderId ||
          existingSession.amount_total !== totalInCents ||
          existingSession.currency?.toLowerCase() !== "usd" ||
          existingSession.mode !== "payment" ||
          existingSession.payment_status !== "unpaid" ||
          !Number.isSafeInteger(existingSession.expires_at)
        ) {
          return res.status(409).json({
            error:
              "Existing Stripe checkout is no longer available. Please contact support.",
          });
        }

        // Identity, amount, and payment details have been verified.
        // Handle expired Stripe sessions before allowing recovery.

        // Only open Stripe sessions may be reused.
        if (
          existingSession.status !== "open" &&
          existingSession.status !== "expired"
        ) {
          return res.status(409).json({
            error:
              "Existing Stripe checkout is no longer available. Please contact support.",
          });
        }

        // Stripe verification passed.
        // Recheck the latest Firestore state before allowing session reuse.
        const recoveryAllowed = await db.runTransaction(async (transaction) => {
          const latestAttemptSnapshot =
            await transaction.get(checkoutAttemptRef);
          const latestOrderSnapshot = await transaction.get(existingOrderRef);
          const latestActiveSnapshot = await transaction.get(activeCheckoutRef);
          if (!latestAttemptSnapshot.exists || !latestOrderSnapshot.exists) {
            return false;
          }

          const latestAttempt = latestAttemptSnapshot.data();
          const latestOrder = latestOrderSnapshot.data();

          const latestOrderTotalInCents = Math.round(
            Number(latestOrder.total) * 100,
          );

          const latestActive = latestActiveSnapshot.exists
            ? latestActiveSnapshot.data()
            : null;

          return (
            latestActive !== null &&
            latestActive.userId === userId &&
            latestActive.checkoutAttemptId === checkoutAttemptId &&
            latestActive.orderId === attemptClaim.orderId &&
            latestAttempt.userId === userId &&
            latestAttempt.orderId === attemptClaim.orderId &&
            latestAttempt.fingerprint === checkoutFingerprint &&
            latestAttempt.status === "session_ready" &&
            latestAttempt.stripeSessionId === existingSession.id &&
            latestOrder.userId === userId &&
            latestOrder.orderId === attemptClaim.orderId &&
            latestOrder.checkoutAttemptId === checkoutAttemptId &&
            latestOrder.paymentStatus === "pending" &&
            latestOrder.inventoryStatus === "reserved" &&
            latestAttempt.inventoryStatus === "reserved" &&
            latestOrder.stripeSessionId === existingSession.id &&
            Number.isSafeInteger(latestOrderTotalInCents) &&
            latestOrderTotalInCents === totalInCents
          );
        });

        if (!recoveryAllowed) {
          // Retire an expired checkout only after verifying
          // Stripe payment status and Firestore inventory release.
          if (
            existingSession.status === "expired" &&
            existingSession.payment_status === "unpaid"
          ) {
            const expiredCheckoutCleared = await db.runTransaction(
              async (transaction) => {
                const latestAttemptSnapshot =
                  await transaction.get(checkoutAttemptRef);

                const latestOrderSnapshot =
                  await transaction.get(existingOrderRef);

                const latestActiveSnapshot =
                  await transaction.get(activeCheckoutRef);

                // Both checkout records must still exist.
                if (
                  !latestAttemptSnapshot.exists ||
                  !latestOrderSnapshot.exists
                ) {
                  return false;
                }

                const latestAttempt = latestAttemptSnapshot.data();
                const latestOrder = latestOrderSnapshot.data();

                // Verify checkout identity, session and inventory state.
                if (
                  latestAttempt.userId !== userId ||
                  latestAttempt.orderId !== attemptClaim.orderId ||
                  latestAttempt.fingerprint !== checkoutFingerprint ||
                  latestAttempt.stripeSessionId !== existingSession.id ||
                  latestOrder.userId !== userId ||
                  latestOrder.orderId !== attemptClaim.orderId ||
                  latestOrder.checkoutAttemptId !== checkoutAttemptId ||
                  latestOrder.stripeSessionId !== existingSession.id ||
                  !isReleasedCheckout(latestAttempt, latestOrder)
                ) {
                  return false;
                }

                // Another request may have already cleared the coordinator.
                if (!latestActiveSnapshot.exists) {
                  return true;
                }

                const latestActive = latestActiveSnapshot.data();

                // Never delete a newer or unrelated checkout coordinator.
                if (
                  latestActive.userId !== userId ||
                  latestActive.checkoutAttemptId !== checkoutAttemptId ||
                  latestActive.orderId !== attemptClaim.orderId ||
                  latestActive.fingerprint !== checkoutFingerprint
                ) {
                  return false;
                }

                // All reads and verification checks are complete.
                transaction.delete(activeCheckoutRef);

                return true;
              },
            );

            if (expiredCheckoutCleared) {
              return res.status(409).json({
                code: "CHECKOUT_SESSION_EXPIRED",
                error:
                  "Your previous checkout expired. Please click Pay Securely again to start a new checkout.",
              });
            }
          }

          return res.status(409).json({
            error:
              "Checkout state changed. Please contact support before retrying.",
          });
        }

        // Never resume a Stripe session that is not open.
        if (existingSession.status !== "open") {
          return res.status(409).json({
            error:
              "This checkout session is no longer open. Please contact support.",
          });
        }

        // Only open Embedded Checkout Sessions with a client secret can be reused.
        if (
          existingSession.ui_mode !== "embedded_page" ||
          typeof existingSession.client_secret !== "string" ||
          existingSession.client_secret.length === 0
        ) {
          return res.status(409).json({
            error:
              "Existing Embedded Checkout Session is unavailable. Please contact support.",
          });
        }

        // Final Firestore verification passed.
        // Recheck expiration immediately before returning the existing URL.
        if (
          existingSession.expires_at <= Math.floor(Date.now() / 1000) ||
          existingSession.expires_at <= 0
        ) {
          return res.status(409).json({
            code: "CHECKOUT_EXPIRATION_PENDING",
            error:
              "Your checkout is expiring. Please wait a moment and try again.",
          });
        }

        // Reuse the verified Stripe Checkout Session.
        // Never create a second session for the same checkout attempt.
        return res.status(200).json({
          sessionId: existingSession.id,
          clientSecret: existingSession.client_secret,
        });
      }

      const orderId = attemptClaim.orderId;

      // Record the intended inventory reservation deadline.
      // Use one expiration deadline for Stripe and Firestore.
      const checkoutExpiresAt =
        Math.floor(Date.now() / 1000) + INVENTORY_RESERVATION_SECONDS + 60;

      const reservationExpiresAt = admin.firestore.Timestamp.fromMillis(
        checkoutExpiresAt * 1000,
      );

      const orderRef = db
        .collection("users")
        .doc(userId)
        .collection("orders")
        .doc(orderId);

      const checkoutConfig = {
        ui_mode: "embedded_page",
        redirect_on_completion: "if_required",
        mode: "payment",
        allowed_payment_method_types: ["card"],
        line_items: lineItems,

        // Keep Stripe Checkout within the inventory reservation window.
        expires_at: checkoutExpiresAt,

        // Return customers to Dazzle Crystals after any required redirect.
        return_url:
          "https://khwazavali.github.io/Dazzle-crystals/checkout.html?payment=return&session_id={CHECKOUT_SESSION_ID}",

        client_reference_id: userId,
        metadata: {
          userId: userId,
          orderId: orderId,
        },
      };

      // Prepare order details before payment
      const pendingOrder = {
        orderId: orderId,
        userId: userId,
        checkoutAttemptId: checkoutAttemptId,

        shipping: {
          name: String(req.body.shipping.name || "").trim(),
          email: String(req.body.shipping.email || "").trim(),
          phone: String(req.body.shipping.phone || "").trim(),
          street: String(req.body.shipping.street || "").trim(),
          city: String(req.body.shipping.city || "").trim(),
          state: String(req.body.shipping.state || "").trim(),
          zip: zip,
        },

        items: validatedItems.map((item) => ({
          id: item.id,
          name: item.name,
          price: item.priceInCents / 100,
          quantity: item.quantity,
          stockAtCheckout: item.stockAtCheckout,
        })),

        subtotal: subtotalInCents / 100,
        delivery: shippingInCents / 100,
        total: totalInCents / 100,

        status: "Pending Payment",
        paymentStatus: "pending",

        // Inventory reservation tracking.
        // Inventory is not reserved until the reservation transaction succeeds.
        inventoryStatus: "not_reserved",
        reservationExpiresAt: reservationExpiresAt,

        // Stripe Checkout Session ID will be saved after session creation
        stripeSessionId: null,

        date: new Date().toLocaleDateString("en-US"),

        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      // Create a Stripe Checkout Session with order tracking
      const createStripeSession = async () => {
        return await stripe.checkout.sessions.create(checkoutConfig, {
          idempotencyKey: `checkout_${orderId}`,
        });
      };

      // Return only a valid Embedded Checkout Session to the frontend.
      const sendCheckoutResponse = (checkoutSession) => {
        if (
          checkoutSession?.ui_mode !== "embedded_page" ||
          typeof checkoutSession.client_secret !== "string" ||
          checkoutSession.client_secret.length === 0
        ) {
          console.error("Invalid Embedded Checkout Session response:", {
            sessionId: checkoutSession?.id,
            uiMode: checkoutSession?.ui_mode,
          });

          return res.status(503).json({
            error: "Secure payment form is temporarily unavailable.",
          });
        }

        return res.status(200).json({
          sessionId: checkoutSession.id,
          clientSecret: checkoutSession.client_secret,
        });
      };

      // Save the pending order before creating the Stripe session.
      // If saving fails, do not proceed to Stripe.
      try {
        await db.runTransaction(async (transaction) => {
          const attemptSnapshot = await transaction.get(checkoutAttemptRef);
          const orderSnapshot = await transaction.get(orderRef);
          const activeSnapshot = await transaction.get(activeCheckoutRef);

          // Read every product inside the transaction before making writes.

          const inventorySnapshots = [];

          for (const item of validatedItems) {
            const productRef = db.collection("products").doc(item.id);
            const productSnapshot = await transaction.get(productRef);

            inventorySnapshots.push({
              item: { ...item, productRef },
              productSnapshot,
            });
          }

          const activeCheckout = activeSnapshot.exists
            ? activeSnapshot.data()
            : null;

          if (
            !activeCheckout ||
            activeCheckout.userId !== userId ||
            activeCheckout.checkoutAttemptId !== checkoutAttemptId ||
            activeCheckout.orderId !== orderId ||
            !attemptSnapshot.exists ||
            attemptSnapshot.data().userId !== userId ||
            attemptSnapshot.data().orderId !== orderId ||
            attemptSnapshot.data().fingerprint !== checkoutFingerprint ||
            attemptSnapshot.data().status !== "claimed" ||
            orderSnapshot.exists
          ) {
            throw new Error("Invalid pending order creation state");
          }

          // Validate all inventory before reserving anything.
          for (const { item, productSnapshot } of inventorySnapshots) {
            if (!productSnapshot.exists) {
              throw new Error(`Product no longer exists: ${item.id}`);
            }

            const product = productSnapshot.data();
            const stock = product.stock;
            const reservedStock = product.reservedStock ?? 0;

            if (
              !Number.isSafeInteger(stock) ||
              stock < 0 ||
              !Number.isSafeInteger(reservedStock) ||
              reservedStock < 0 ||
              reservedStock > stock ||
              stock - reservedStock < item.quantity
            ) {
              const inventoryError = new Error(
                `Insufficient inventory for product: ${item.id}`,
              );
              inventoryError.code = "CHECKOUT_OUT_OF_STOCK";
              throw inventoryError;
            }
          }

          // Capture the original cart entries before creating the order.
          const purchasedCartEntries = [];

          for (const item of validatedItems) {
            const cartItemRef = db
              .collection("users")
              .doc(userId)
              .collection("cart")
              .doc(item.id);

            const cartItemSnapshot = await transaction.get(cartItemRef);

            if (cartItemSnapshot.exists && cartItemSnapshot.updateTime) {
              purchasedCartEntries.push({
                productId: item.id,
                updateTime: cartItemSnapshot.updateTime,
              });
            }
          }

          // Reserve all products in the same Firestore transaction.
          for (const { item } of inventorySnapshots) {
            transaction.update(item.productRef, {
              reservedStock: admin.firestore.FieldValue.increment(
                item.quantity,
              ),
            });
          }

          // Save the order as reserved.
          transaction.create(orderRef, {
            ...pendingOrder,
            inventoryStatus: "reserved",
            purchasedCartEntries,
          });

          transaction.update(checkoutAttemptRef, {
            orderCreatedAt: admin.firestore.FieldValue.serverTimestamp(),

            // Track the inventory reservation for recovery and release.
            inventoryStatus: "reserved",
            reservationExpiresAt: reservationExpiresAt,
          });
        });
      } catch (orderError) {
        console.error("Failed to create pending checkout order:", orderError);

        // Only a definitive inventory rejection can be safely retired here.
        // Unknown transaction failures must remain available for reconciliation.
        if (orderError.code === "CHECKOUT_OUT_OF_STOCK") {
          try {
            const failedAttemptRecorded = await db.runTransaction(
              async (transaction) => {
                const attemptSnapshot =
                  await transaction.get(checkoutAttemptRef);
                const orderSnapshot = await transaction.get(orderRef);

                if (
                  !attemptSnapshot.exists ||
                  orderSnapshot.exists ||
                  attemptSnapshot.data().userId !== userId ||
                  attemptSnapshot.data().orderId !== orderId ||
                  attemptSnapshot.data().fingerprint !== checkoutFingerprint ||
                  attemptSnapshot.data().status !== "claimed"
                ) {
                  return false;
                }

                transaction.update(checkoutAttemptRef, {
                  status: "failed",
                  failureReason: "insufficient_inventory",
                  failedAt: admin.firestore.FieldValue.serverTimestamp(),
                });

                return true;
              },
            );

            if (failedAttemptRecorded) {
              return res.status(409).json({
                code: "CHECKOUT_ATTEMPT_FAILED",
                error:
                  "One or more products are currently unavailable. Please review your cart and try again.",
              });
            }
          } catch (recoveryError) {
            console.error(
              "Failed to record inventory rejection:",
              recoveryError,
            );
          }
        }

        // Preserve uncertain states rather than risk duplicate reservations.
        return res.status(503).json({
          error:
            "Checkout could not be prepared. Please contact support before retrying.",
        });
      }

      // Create Stripe Checkout Session and handle failures
      let checkoutSession;

      // Record intent before contacting Stripe.
      // If Firestore fails, do not send a Stripe request.
      try {
        const stripeRequestAuthorized = await db.runTransaction(
          async (transaction) => {
            const attemptSnapshot = await transaction.get(checkoutAttemptRef);
            const orderSnapshot = await transaction.get(orderRef);
            const activeSnapshot = await transaction.get(activeCheckoutRef);

            if (
              !attemptSnapshot.exists ||
              !orderSnapshot.exists ||
              !activeSnapshot.exists
            ) {
              return false;
            }

            const attempt = attemptSnapshot.data();
            const order = orderSnapshot.data();
            const active = activeSnapshot.data();

            if (
              active.userId !== userId ||
              active.checkoutAttemptId !== checkoutAttemptId ||
              active.orderId !== orderId ||
              active.fingerprint !== checkoutFingerprint ||
              attempt.userId !== userId ||
              attempt.fingerprint !== checkoutFingerprint ||
              attempt.orderId !== orderId ||
              attempt.status !== "claimed" ||
              attempt.inventoryStatus !== "reserved" ||
              order.userId !== userId ||
              order.orderId !== orderId ||
              order.checkoutAttemptId !== checkoutAttemptId ||
              order.paymentStatus !== "pending" ||
              order.inventoryStatus !== "reserved" ||
              attempt.stripeRequestStartedAt
            ) {
              return false;
            }

            transaction.update(checkoutAttemptRef, {
              stripeRequestStartedAt:
                admin.firestore.FieldValue.serverTimestamp(),
            });

            return true;
          },
        );

        if (!stripeRequestAuthorized) {
          return res.status(409).json({
            code: "CHECKOUT_RECONCILIATION_REQUIRED",
            error:
              "Checkout state changed before payment initialization. Please contact support.",
          });
        }
      } catch (trackingError) {
        console.error("Failed to record Stripe request start:", trackingError);

        // Preserve the reservation for safe reconciliation.
        // Do not assume the Stripe request was never received.
        try {
          await db.runTransaction(async (transaction) => {
            const attemptSnapshot = await transaction.get(checkoutAttemptRef);
            const orderSnapshot = await transaction.get(orderRef);

            if (
              !attemptSnapshot.exists ||
              !orderSnapshot.exists ||
              attemptSnapshot.data().userId !== userId ||
              attemptSnapshot.data().orderId !== orderId ||
              attemptSnapshot.data().status !== "claimed" ||
              attemptSnapshot.data().inventoryStatus !== "reserved" ||
              orderSnapshot.data().paymentStatus !== "pending" ||
              orderSnapshot.data().inventoryStatus !== "reserved" ||
              orderSnapshot.data().inventoryStatus !== "reserved"
            ) {
              throw new Error(
                "Checkout state changed during recovery tracking",
              );
            }

            transaction.update(orderRef, {
              status: "Checkout Error - Review Required",
              inventoryReviewReason: "stripe_request_tracking_failed",
              inventoryReviewAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            transaction.update(checkoutAttemptRef, {
              status: "review_required",
              reviewReason: "stripe_request_tracking_failed",
              reviewRequiredAt: admin.firestore.FieldValue.serverTimestamp(),
            });
          });
        } catch (recoveryTrackingError) {
          console.error(
            "Failed to preserve checkout recovery state:",
            recoveryTrackingError,
          );
        }

        return res.status(503).json({
          error:
            "Checkout requires verification. Please contact support before retrying.",
        });
      }

      try {
        checkoutSession = await createStripeSession();
      } catch (stripeError) {
        console.error("Stripe Checkout Session creation failed:", stripeError);

        // Only a clearly identified Stripe parameter-validation rejection
        // is eligible for immediate inventory release.
        // Network failures, timeouts, 5xx and ambiguous errors remain reserved.
        const isDefinitiveRejection =
          stripeError?.type === "StripeInvalidRequestError" &&
          stripeError?.statusCode === 400 &&
          typeof stripeError?.requestId === "string" &&
          stripeError.requestId.length > 0 &&
          typeof stripeError?.param === "string" &&
          stripeError.param.length > 0;

        if (isDefinitiveRejection) {
          try {
            await db.runTransaction(async (transaction) => {
              const attemptSnapshot = await transaction.get(checkoutAttemptRef);
              const orderSnapshot = await transaction.get(orderRef);
              const activeSnapshot = await transaction.get(activeCheckoutRef);

              if (
                !attemptSnapshot.exists ||
                !orderSnapshot.exists ||
                !activeSnapshot.exists
              ) {
                throw new Error("Checkout records missing");
              }

              const attempt = attemptSnapshot.data();
              const order = orderSnapshot.data();

              const activeCheckout = activeSnapshot.exists
                ? activeSnapshot.data()
                : null;

              if (
                !activeCheckout ||
                activeCheckout.userId !== userId ||
                activeCheckout.checkoutAttemptId !== checkoutAttemptId ||
                activeCheckout.orderId !== orderId ||
                attempt.orderId !== orderId ||
                order.checkoutAttemptId !== checkoutAttemptId ||
                attempt.status !== "claimed" ||
                attempt.inventoryStatus !== "reserved" ||
                order.inventoryStatus !== "reserved" ||
                order.paymentStatus !== "pending" ||
                order.stripeSessionId != null ||
                attempt.stripeSessionId != null
              ) {
                throw new Error(
                  "Checkout state changed; inventory release blocked",
                );
              }

              // Firestore requires transaction reads before writes.
              const inventoryItems = [];

              for (const item of validatedItems) {
                const productSnapshot = await transaction.get(item.productRef);

                inventoryItems.push({
                  item,
                  productSnapshot,
                });
              }

              // Reuse the existing inventory release helper.
              releaseReservedInventory(transaction, inventoryItems);

              transaction.update(orderRef, {
                status: "Checkout Failed",
                inventoryStatus: "released",
                inventoryReleasedAt:
                  admin.firestore.FieldValue.serverTimestamp(),
                inventoryRecoveryReason:
                  "stripe_definitive_validation_rejection",
                paymentStatus: "pending",
                checkoutErrorAt: admin.firestore.FieldValue.serverTimestamp(),
                stripeErrorRequestId: stripeError.requestId,
                stripeErrorCode: stripeError.code || null,
                stripeErrorParam: stripeError.param,
              });

              transaction.update(checkoutAttemptRef, {
                status: "failed",
                inventoryStatus: "released",
                inventoryReleasedAt:
                  admin.firestore.FieldValue.serverTimestamp(),
                failureReason: "stripe_definitive_validation_rejection",

                // Stripe explicitly rejected session creation.
                // No payable Checkout Session was created by this request.
                stripeRejectionConfirmed: true,

                failedAt: admin.firestore.FieldValue.serverTimestamp(),
              });
            });

            return res.status(502).json({
              code: "CHECKOUT_STRIPE_REJECTED",
              error: "Payment checkout could not be started. Please try again.",
            });
          } catch (releaseError) {
            console.error(
              "Failed to release inventory after Stripe rejection:",
              releaseError,
            );

            // Do not claim inventory was released if the transaction failed.
            return res.status(503).json({
              code: "CHECKOUT_RECONCILIATION_REQUIRED",
              error: "Checkout requires verification. Please contact support.",
            });
          }
        }

        // Preserve the original safe behavior for uncertain Stripe errors.
        try {
          await db.runTransaction(async (transaction) => {
            const attemptSnapshot = await transaction.get(checkoutAttemptRef);
            const orderSnapshot = await transaction.get(orderRef);

            if (
              !attemptSnapshot.exists ||
              !orderSnapshot.exists ||
              attemptSnapshot.data().orderId !== orderId ||
              attemptSnapshot.data().status !== "claimed" ||
              orderSnapshot.data().paymentStatus !== "pending"
            ) {
              throw new Error("Checkout state requires manual reconciliation");
            }

            transaction.update(orderRef, {
              status: "Checkout Error - Review Required",
              checkoutErrorAt: admin.firestore.FieldValue.serverTimestamp(),
              inventoryStatus: "reserved",
              inventoryReviewReason: "stripe_session_creation_uncertain",
            });

            transaction.update(checkoutAttemptRef, {
              status: "review_required",
              reviewReason: "stripe_session_creation_uncertain",
              reviewRequiredAt: admin.firestore.FieldValue.serverTimestamp(),
            });
          });
        } catch (reconciliationError) {
          console.error(
            "Failed to record uncertain Stripe checkout:",
            reconciliationError,
          );
        }

        return res.status(502).json({
          code: "CHECKOUT_STRIPE_OUTCOME_UNCERTAIN",
          error:
            "Checkout could not be confirmed. Please contact support before retrying.",
        });
      }

      // Attach the Stripe Session ID to the pending order
      try {
        await db.runTransaction(async (transaction) => {
          const attemptSnapshot = await transaction.get(checkoutAttemptRef);
          const orderSnapshot = await transaction.get(orderRef);
          const activeSnapshot = await transaction.get(activeCheckoutRef);

          const activeCheckout = activeSnapshot.exists
            ? activeSnapshot.data()
            : null;

          if (
            !attemptSnapshot.exists ||
            !orderSnapshot.exists ||
            !activeCheckout ||
            activeCheckout.userId !== userId ||
            activeCheckout.checkoutAttemptId !== checkoutAttemptId ||
            activeCheckout.orderId !== orderId ||
            activeCheckout.fingerprint !== checkoutFingerprint ||
            attemptSnapshot.data().userId !== userId ||
            attemptSnapshot.data().orderId !== orderId ||
            attemptSnapshot.data().fingerprint !== checkoutFingerprint ||
            attemptSnapshot.data().status !== "claimed" ||
            attemptSnapshot.data().inventoryStatus !== "reserved" ||
            orderSnapshot.data().userId !== userId ||
            orderSnapshot.data().orderId !== orderId ||
            orderSnapshot.data().checkoutAttemptId !== checkoutAttemptId ||
            orderSnapshot.data().paymentStatus !== "pending" ||
            orderSnapshot.data().inventoryStatus !== "reserved" ||
            orderSnapshot.data().stripeSessionId != null
          ) {
            throw new Error("Checkout attempt or order state is invalid");
          }

          transaction.update(orderRef, {
            stripeSessionId: checkoutSession.id,
          });

          transaction.update(checkoutAttemptRef, {
            status: "session_ready",
            stripeSessionId: checkoutSession.id,
            sessionReadyAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        });
      } catch (firestoreError) {
        console.error(
          "Failed to link Stripe session to Firestore order:",
          firestoreError,
        );

        // Attempt to expire the unpaid Stripe Checkout Session
        try {
          const expiredSession = await stripe.checkout.sessions.expire(
            checkoutSession.id,
          );

          console.log("Stripe Checkout Session expiration result:", {
            sessionId: expiredSession.id,
            status: expiredSession.status,
            paymentStatus: expiredSession.payment_status,
          });
        } catch (expireError) {
          console.error(
            "Failed to expire Stripe Checkout Session:",
            expireError,
          );
        }

        // Record the inventory recovery reason without releasing stock.
        // The Stripe Session must be reconciled before inventory is released.
        try {
          await orderRef.update({
            inventoryReviewReason: "firestore_session_link_failed",
            inventoryReviewSessionId: checkoutSession.id,
            inventoryReviewAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        } catch (inventoryTrackingError) {
          console.error(
            "Failed to record inventory recovery details:",
            inventoryTrackingError,
          );
        }

        // Stripe created a session, but Firestore linking failed.
        // Preserve the attempt for reconciliation.
        // Never automatically create a replacement Stripe session.
        try {
          await db.runTransaction(async (transaction) => {
            const attemptSnapshot = await transaction.get(checkoutAttemptRef);

            if (!attemptSnapshot.exists) {
              throw new Error("Checkout attempt missing during reconciliation");
            }

            const attempt = attemptSnapshot.data();

            // Never overwrite a completed checkout attempt.
            if (attempt.status === "completed") {
              return;
            }

            // Only the original claimed attempt can enter review.
            if (
              attempt.userId !== userId ||
              attempt.orderId !== orderId ||
              attempt.status !== "claimed"
            ) {
              throw new Error(
                "Checkout attempt state changed during reconciliation",
              );
            }

            transaction.update(checkoutAttemptRef, {
              status: "review_required",
              stripeSessionId: checkoutSession.id,
              reviewReason: "firestore_session_link_failed",
              reviewRequiredAt: admin.firestore.FieldValue.serverTimestamp(),
            });
          });
        } catch (trackingError) {
          console.error(
            "Failed to record checkout attempt for reconciliation:",
            trackingError,
          );
        }

        return res.status(503).json({
          error:
            "Checkout could not be confirmed. Please contact support before trying again.",
        });
      }

      // Return the secure Stripe Checkout URL
      return sendCheckoutResponse(checkoutSession);
    } catch (error) {
      console.error("Checkout error:", error);

      return res.status(500).json({
        error: "Unable to process checkout. Please try again.",
      });
    }
  },
);

// Stripe webhook for secure payment verification
exports.stripeWebhook = onRequest(
  {
    secrets: [stripeSecretKey, stripeWebhookSecret],
    cors: false,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      return res.status(405).send("Method not allowed");
    }

    const signature = req.headers["stripe-signature"];

    if (!signature) {
      return res.status(400).send("Missing Stripe signature");
    }

    let event;

    try {
      const stripe = new Stripe(stripeSecretKey.value());

      event = stripe.webhooks.constructEvent(
        req.rawBody,
        signature,
        stripeWebhookSecret.value(),
      );
    } catch (error) {
      console.error(
        "Stripe webhook signature verification failed:",
        error.message,
      );
      return res.status(400).send("Invalid webhook signature");
    }

    // Process completed Stripe Checkout payments
    try {
      if (event.type === "checkout.session.completed") {
        const session = event.data.object;

        // Only payment-mode Checkout Sessions can confirm orders.
        if (session.mode !== "payment") {
          console.error(
            "Unexpected Stripe Checkout Session mode:",
            session.mode,
          );
          return res.status(400).send("Invalid Checkout Session mode");
        }

        // Confirm that Stripe completed the Checkout Session.
        if (session.status !== "complete") {
          console.error("Unexpected Checkout Session status:", session.status);
          return res.status(400).send("Checkout Session is not complete");
        }

        // Only process confirmed payments
        if (session.payment_status !== "paid") {
          return res.status(200).send("Payment not yet confirmed");
        }

        // Retrieve order references from Stripe metadata
        const userId = session.metadata?.userId;
        const orderId = session.metadata?.orderId;

        if (!userId && !orderId) {
          console.log(
            "Ignoring Checkout Session without Dazzle Crystals metadata:",
            session.id,
          );
          return res.status(200).send("Unrelated checkout acknowledged");
        }

        if (!userId || !orderId) {
          console.error("Incomplete Stripe order metadata:", session.id);
          return res.status(400).send("Incomplete order metadata");
        }

        // Locate the pending order using Stripe metadata
        const orderRef = admin
          .firestore()
          .collection("users")
          .doc(userId)
          .collection("orders")
          .doc(orderId);

        let orderSnapshot;

        try {
          orderSnapshot = await orderRef.get();
        } catch (error) {
          console.error("Failed to retrieve pending order:", error);
          return res.status(503).send("Order lookup failed");
        }

        if (!orderSnapshot.exists) {
          console.error("Pending order not found:", orderId);
          return res.status(503).send("Pending order not found");
        }

        const order = orderSnapshot.data();

        // A missing session ID may indicate Firestore is still being updated.
        // Return 503 so Stripe can retry the webhook delivery.
        if (!order.stripeSessionId) {
          console.warn(
            "Stripe Session ID not saved yet. Requesting webhook retry:",
            {
              orderId,
              stripeSessionId: session.id,
              stripeEventId: event.id,
            },
          );

          return res.status(503).send("Order session linking pending");
        }

        // A different saved session ID is a genuine mismatch.
        if (order.stripeSessionId !== session.id) {
          console.error("Stripe Session ID mismatch:", orderId);

          return res.status(400).send("Stripe Session verification failed");
        }

        // Verify the payment amount and currency
        const expectedAmountInCents = Math.round(Number(order.total) * 100);

        if (
          !Number.isSafeInteger(expectedAmountInCents) ||
          expectedAmountInCents <= 0 ||
          session.amount_total !== expectedAmountInCents ||
          session.currency?.toLowerCase() !== "usd"
        ) {
          console.error("Payment amount or currency mismatch:", orderId);

          return res.status(400).send("Payment verification failed");
        }

        // Handle duplicate Stripe webhook events securely
        // Allow pending and already-paid orders to reach the same
        // Firestore transaction for consistent payment verification.
        if (!["pending", "paid"].includes(order.paymentStatus)) {
          console.error("Invalid payment status:", orderId);

          return res.status(400).send("Invalid order payment status");
        }

        // Atomically confirm the payment in Firestore
        const confirmPayment = async () => {
          return await admin.firestore().runTransaction(async (transaction) => {
            const latestSnapshot = await transaction.get(orderRef);

            if (!latestSnapshot.exists) {
              throw new Error("Order no longer exists");
            }

            const latestOrder = latestSnapshot.data();

            // Locate the checkout attempt associated with this order.
            const attemptId = latestOrder.checkoutAttemptId;

            if (
              typeof attemptId !== "string" ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                attemptId,
              )
            ) {
              throw new Error("Missing or invalid checkout attempt ID");
            }

            const attemptRef = admin
              .firestore()
              .collection("users")
              .doc(userId)
              .collection("checkoutAttempts")
              .doc(attemptId);

            const attemptSnapshot = await transaction.get(attemptRef);

            if (!attemptSnapshot.exists) {
              throw new Error("Checkout attempt not found");
            }

            const attempt = attemptSnapshot.data();

            // Read the active checkout before making transaction writes.
            const activeCheckoutRef = admin
              .firestore()
              .collection("users")
              .doc(userId)
              .collection("checkoutState")
              .doc("active");

            const activeCheckoutSnapshot =
              await transaction.get(activeCheckoutRef);

            const activeCheckout = activeCheckoutSnapshot.exists
              ? activeCheckoutSnapshot.data()
              : null;

            // Only clear the coordinator belonging to this exact checkout.
            const ownsActiveCheckout =
              activeCheckout !== null &&
              activeCheckout.userId === userId &&
              activeCheckout.orderId === orderId &&
              activeCheckout.checkoutAttemptId === attemptRef.id &&
              activeCheckout.fingerprint === attempt.fingerprint;

            // Validate the order's inventory records before finalizing payment.
            if (
              !Array.isArray(latestOrder.items) ||
              latestOrder.items.length === 0
            ) {
              throw new Error("Paid order has no inventory items");
            }

            for (const item of latestOrder.items) {
              if (
                typeof item.id !== "string" ||
                item.id.trim() === "" ||
                !Number.isSafeInteger(item.quantity) ||
                item.quantity < 1
              ) {
                throw new Error("Invalid paid order inventory item");
              }
            }

            // Read all purchased products before making transaction writes.
            const paymentInventoryItems = [];

            for (const item of latestOrder.items) {
              const productRef = admin
                .firestore()
                .collection("products")
                .doc(item.id);

              const productSnapshot = await transaction.get(productRef);

              if (!productSnapshot.exists) {
                throw new Error(`Purchased product not found: ${item.id}`);
              }

              paymentInventoryItems.push({
                item,
                productRef,
                productSnapshot,
              });
            }

            if (
              attempt.userId !== userId ||
              attempt.orderId !== orderId ||
              latestOrder.checkoutAttemptId !== attemptRef.id ||
              attempt.stripeSessionId !== session.id ||
              !["session_ready", "completed"].includes(attempt.status)
            ) {
              throw new Error("Checkout attempt verification failed");
            }

            // A pending order must have a session-ready attempt.
            // A completed attempt must belong to an already-paid order.
            if (
              latestOrder.paymentStatus === "pending" &&
              attempt.status !== "session_ready"
            ) {
              throw new Error(
                "Pending order has an invalid checkout attempt status",
              );
            }

            if (latestOrder.paymentStatus === "paid") {
              const latestAmount = Math.round(Number(latestOrder.total) * 100);

              if (
                latestOrder.userId !== userId ||
                latestOrder.orderId !== orderId ||
                latestOrder.status !== "Confirmed" ||
                latestOrder.inventoryStatus !== "sold" ||
                attempt.inventoryStatus !== "sold" ||
                session.client_reference_id !== userId ||
                latestOrder.stripeSessionId !== session.id ||
                !Number.isSafeInteger(latestAmount) ||
                latestAmount <= 0 ||
                latestAmount !== session.amount_total ||
                session.currency?.toLowerCase() !== "usd" ||
                session.payment_status !== "paid" ||
                attempt.status !== "completed"
              ) {
                throw new Error(
                  "Paid order or checkout attempt verification failed",
                );
              }

              if (ownsActiveCheckout) {
                transaction.delete(activeCheckoutRef);
              }

              return "already_paid";
            }

            // Verify the latest order details before updating
            const latestAmount = Math.round(Number(latestOrder.total) * 100);

            if (
              latestOrder.paymentStatus !== "pending" ||
              latestOrder.userId !== userId ||
              latestOrder.orderId !== orderId ||
              session.client_reference_id !== userId ||
              latestOrder.stripeSessionId !== session.id ||
              !Number.isSafeInteger(latestAmount) ||
              latestAmount <= 0 ||
              latestAmount !== session.amount_total ||
              session.currency?.toLowerCase() !== "usd" ||
              session.payment_status !== "paid"
            ) {
              throw new Error("Order verification failed");
            }

            // Only an active reservation can be converted into a sale.
            assertActiveInventoryReservation(latestOrder, attempt);

            // Validate every product before making transaction writes.
            for (const {
              item,
              productRef,
              productSnapshot,
            } of paymentInventoryItems) {
              const product = productSnapshot.data();
              const stock = product.stock;
              const reservedStock = product.reservedStock ?? 0;

              if (
                !Number.isSafeInteger(stock) ||
                !Number.isSafeInteger(reservedStock) ||
                stock < item.quantity ||
                reservedStock < item.quantity ||
                reservedStock > stock
              ) {
                throw new Error(`Invalid reserved inventory for: ${item.id}`);
              }
            }

            // Identify purchased cart entries that have not changed.
            const cartEntriesToDelete = [];

            const purchasedCartEntries = Array.isArray(
              latestOrder.purchasedCartEntries,
            )
              ? latestOrder.purchasedCartEntries
              : [];

            const purchasedProductIds = new Set(
              paymentInventoryItems.map(({ item }) => item.id),
            );

            for (const entry of purchasedCartEntries) {
              if (
                !entry ||
                typeof entry.productId !== "string" ||
                !purchasedProductIds.has(entry.productId) ||
                !(entry.updateTime instanceof admin.firestore.Timestamp)
              ) {
                continue;
              }

              const cartItemRef = admin
                .firestore()
                .collection("users")
                .doc(userId)
                .collection("cart")
                .doc(entry.productId);

              const cartItemSnapshot = await transaction.get(cartItemRef);

              if (
                cartItemSnapshot.exists &&
                cartItemSnapshot.updateTime &&
                cartItemSnapshot.updateTime.isEqual(entry.updateTime)
              ) {
                cartEntriesToDelete.push(cartItemRef);
              }
            }

            // Convert reserved inventory into sold inventory.
            for (const { item, productRef } of paymentInventoryItems) {
              transaction.update(productRef, {
                stock: admin.firestore.FieldValue.increment(-item.quantity),
                reservedStock: admin.firestore.FieldValue.increment(
                  -item.quantity,
                ),
              });
            }

            // Remove only unchanged cart entries included in this purchase.
            for (const cartItemRef of cartEntriesToDelete) {
              transaction.delete(cartItemRef);
            }

            // Confirm the order and complete its checkout attempt atomically.
            transaction.update(orderRef, {
              paymentStatus: "paid",
              status: "Confirmed",
              inventoryStatus: "sold",
              paidAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            transaction.update(attemptRef, {
              status: "completed",
              inventoryStatus: "sold",
              completedAt: admin.firestore.FieldValue.serverTimestamp(),
            });

            // Unlock checkout after successful payment confirmation.
            if (ownsActiveCheckout) {
              transaction.delete(activeCheckoutRef);
            }

            return "confirmed";
          });
        };

        // Confirm the payment using the Firestore transaction
        try {
          const result = await confirmPayment();

          console.log("Stripe payment result:", result);

          return res.status(200).send("Payment processed successfully");
        } catch (error) {
          console.error("Payment confirmation failed:", error);

          return res.status(503).send("Payment confirmation failed");
        }
      }

      // Release reserved inventory after Stripe Checkout expires.
      if (event.type === "checkout.session.expired") {
        const session = event.data.object;

        // Only expired, unpaid payment sessions can release inventory.
        if (
          session.mode !== "payment" ||
          session.status !== "expired" ||
          session.payment_status !== "unpaid"
        ) {
          console.error("Invalid expired Checkout Session state:", {
            stripeSessionId: session.id,
            status: session.status,
            paymentStatus: session.payment_status,
          });

          return res.status(400).send("Invalid expired Checkout Session");
        }

        const userId = session.metadata?.userId;
        const orderId = session.metadata?.orderId;

        if (!userId && !orderId) {
          console.log(
            "Ignoring unrelated expired Checkout Session:",
            session.id,
          );
          return res.status(200).send("Unrelated expiration acknowledged");
        }

        if (!userId || !orderId) {
          console.error(
            "Incomplete expired Checkout Session metadata:",
            session.id,
          );
          return res.status(400).send("Incomplete order metadata");
        }

        try {
          // Verify that the expiration event belongs to this order.
          const orderRef = admin
            .firestore()
            .collection("users")
            .doc(userId)
            .collection("orders")
            .doc(orderId);

          const orderSnapshot = await orderRef.get();

          if (!orderSnapshot.exists) {
            console.error("Expired Checkout Session order not found:", {
              orderId,
              stripeSessionId: session.id,
            });

            return res.status(400).send("Expired Checkout Session mismatch");
          }

          const order = orderSnapshot.data();

          const isNormalExpiration =
            !isInventoryRecoveryRequired(order) &&
            order.stripeSessionId === session.id;

          const isRecoveryExpiration =
            isInventoryRecoveryRequired(order) &&
            order.inventoryReviewReason === "firestore_session_link_failed" &&
            order.inventoryReviewSessionId === session.id;

          if (!isNormalExpiration && !isRecoveryExpiration) {
            console.error("Expired session does not match the saved order:", {
              orderId,
              stripeSessionId: session.id,
            });

            return res.status(400).send("Expired Checkout Session mismatch");
          }

          // The release function independently verifies Stripe's latest
          // Session state before updating inventory in Firestore.

          const result = await releaseOrderInventory(
            userId,
            orderId,
            isRecoveryExpiration ? session.id : null,
          );

          console.log("Expired checkout inventory release:", {
            orderId,
            stripeSessionId: session.id,
            result,
          });

          return res.status(200).send("Expired checkout processed");
        } catch (error) {
          console.error("Expired checkout inventory release failed:", {
            orderId,
            stripeSessionId: session.id,
            error,
          });

          return res.status(503).send("Inventory release requires retry");
        }
      }

      // Do not silently acknowledge delayed successful payments.
      // Return a retryable error until this event type is supported.
      if (event.type === "checkout.session.async_payment_succeeded") {
        console.error(
          "Delayed Stripe payment success requires reconciliation:",
          event.data.object?.id,
        );

        return res
          .status(503)
          .send("Delayed payment confirmation requires reconciliation");
      }

      // Acknowledge other verified Stripe events
      console.log("Stripe event received:", event.type);

      return res.status(200).send("Event acknowledged");
    } catch (error) {
      console.error("Unexpected Stripe webhook processing error:", error);

      if (res.headersSent) {
        return;
      }

      return res.status(503).send("Webhook processing temporarily unavailable");
    }
  },
);
