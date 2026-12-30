import { loadCart } from "./cart-firestore.js";
import { auth, db } from "./firebase.js";

import {
  doc,
  getDoc,
  collection,
  query,
  where,
  getDocs,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";

// Retrieve a verified paid order from Firestore
async function getVerifiedPaidOrder(userId, stripeSessionId) {
  if (
    !userId ||
    !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(stripeSessionId || "")
  ) {
    return null;
  }

  const ordersRef = collection(db, "users", userId, "orders");

  const ordersQuery = query(
    ordersRef,
    where("stripeSessionId", "==", stripeSessionId),
  );

  const ordersSnapshot = await getDocs(ordersQuery);

  if (ordersSnapshot.empty) {
    return null;
  }

  const orderDoc = ordersSnapshot.docs[0];
  const order = orderDoc.data();

  // Only the backend webhook can confirm payment
  if (
    order.paymentStatus !== "paid" ||
    order.userId !== userId ||
    order.stripeSessionId !== stripeSessionId
  ) {
    return null;
  }

  return {
    ...order,
    orderId: orderDoc.id,
  };
}

document.addEventListener("DOMContentLoaded", async function () {
  const name = document.getElementById("name");
  const email = document.getElementById("email");
  const phone = document.getElementById("phone");
  const street = document.getElementById("street");
  const city = document.getElementById("city");
  const state = document.getElementById("state");
  const zip = document.getElementById("zip");

  const deliveryCharge = document.getElementById("delivery-charge");

  zip.addEventListener("input", function () {
    const zipValue = zip.value.trim();

    if (/^\d{5}$/.test(zipValue)) {
      const shipping = 12;

      deliveryCharge.textContent = "$" + shipping.toFixed(2);

      totalElement.textContent = "$" + (total + shipping).toFixed(2);
    } else {
      deliveryCharge.textContent = "Enter 5 digit zipcode";

      totalElement.textContent = "$" + total.toFixed(2);
    }
  });

  const nextBtn = document.getElementById("next-btn");

  // Wait until Firebase Authentication finishes initializing
  await auth.authStateReady();

  const authenticatedUser = auth.currentUser;

  // Load the authenticated customer's Firestore cart
  let cart = [];

  if (authenticatedUser) {
    try {
      cart = await loadCart(authenticatedUser.uid);
    } catch (error) {
      console.error("Failed to load checkout cart:", error);
      alert("Unable to load your cart. Please try again.");
      window.location.href = "cart.html";
      return;
    }
  } else {
    // Guest cart is for display only; payment requires authentication
    cart = JSON.parse(localStorage.getItem("cart_guest") || "[]");
  }

  const cartCount = document.getElementById("cart-count");

  if (cartCount) {
    cartCount.textContent = cart.length;
  }

  const subtotalElement = document.getElementById("checkout-subtotal");
  const totalElement = document.getElementById("checkout-total");

  let total = 0;

  cart.forEach((item) => {
    total += Number(item.price);
  });

  const checkoutItems = document.getElementById("checkout-items");

  cart.forEach((item) => {
    const itemDiv = document.createElement("div");
    itemDiv.classList.add("checkout-item");

    const productRow = document.createElement("div");
    productRow.classList.add("checkout-product-row");

    const productName = document.createElement("p");
    productName.textContent = `${item.name} × 1`;

    const productPrice = document.createElement("span");
    productPrice.textContent = `$${Number(item.price).toFixed(2)}`;

    productRow.appendChild(productName);
    productRow.appendChild(productPrice);

    itemDiv.appendChild(productRow);
    checkoutItems.appendChild(itemDiv);
  });

  subtotalElement.textContent = "$" + total.toFixed(2);

  totalElement.textContent = "$" + total.toFixed(2);

  // STEP NAVIGATION ELEMENTS
  const step1 = document.getElementById("step-1");
  const step2 = document.getElementById("step-2");

  const stepIndicator1 = document.getElementById("step-indicator-1");
  const stepIndicator2 = document.getElementById("step-indicator-2");

  const backBtn = document.getElementById("back-btn");

  function validateForm() {
    const isNameValid = name.value.trim().length >= 2;

    const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value);

    const isPhoneValid = /^\d{10}$/.test(phone.value.trim());

    const isStreetValid = street.value.trim().length >= 5;

    const isCityValid = city.value.trim().length >= 2;

    const isStateValid = state.value !== "";

    const isZipValid = /^\d{5}$/.test(zip.value.trim());

    nextBtn.disabled = !(
      isNameValid &&
      isEmailValid &&
      isPhoneValid &&
      isStreetValid &&
      isCityValid &&
      isStateValid &&
      isZipValid
    );
  }

  // INPUT LISTENERS
  name.addEventListener("input", validateForm);
  email.addEventListener("input", validateForm);
  phone.addEventListener("input", validateForm);
  street.addEventListener("input", validateForm);
  city.addEventListener("input", validateForm);
  state.addEventListener("change", validateForm);
  zip.addEventListener("input", validateForm);

  // NEXT BUTTON
  nextBtn.addEventListener("click", function () {
    // Prevent checkout when the cart is empty
    if (cart.length === 0) {
      alert("Your cart is empty. Please add products before checkout.");
      window.location.href = "cart.html";
      return;
    }

    // Validate shipping details before proceeding
    validateForm();

    if (nextBtn.disabled) {
      alert("Please enter valid shipping details.");
      return;
    }

    step1.style.display = "none";
    step2.style.display = "block";

    stepIndicator1.classList.remove("active");
    stepIndicator2.classList.add("active");
  });

  // BACK BUTTON
  backBtn.addEventListener("click", function () {
    step2.style.display = "none";
    step1.style.display = "block";

    stepIndicator2.classList.remove("active");
    stepIndicator1.classList.add("active");
  });

  // Stripe payment button
  const payBtn = document.getElementById("pay-btn");

  // Keep payment disabled until sandbox checkout is activated
  payBtn.disabled = true;

  const step3 = document.getElementById("step-3");
  const stepIndicator3 = document.getElementById("step-indicator-3");
  const orderIdText = document.getElementById("order-id");

  // Verify payment when customer returns from Stripe
  const urlParams = new URLSearchParams(window.location.search);
  const paymentResult = urlParams.get("payment");
  const stripeSessionId = urlParams.get("session_id");

  // Prevent overlapping payment-verification requests.
  let isVerifyingPayment = false;

  const verifyReturnedPayment = async (sessionId) => {
    if (isVerifyingPayment) return;

    isVerifyingPayment = true;

    try {
      // Wait for Firebase Authentication to initialize
      await auth.authStateReady();

      const user = auth.currentUser;

      if (!user) {
        alert("Please sign in to verify your payment.");
        return;
      }

      // Allow time for Stripe's webhook to confirm the payment
      let order = null;

      for (let attempt = 0; attempt < 6; attempt++) {
        order = await getVerifiedPaidOrder(user.uid, sessionId);

        if (order) {
          break;
        }

        // Wait 2 seconds before checking again
        if (attempt < 5) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }

      if (!order) {
        alert(
          "Your payment confirmation is still pending. Please check your order history shortly.",
        );
        return;
      }

      // Display confirmation only for verified paid orders
      step1.style.display = "none";
      step2.style.display = "none";

      if (step3) {
        step3.hidden = false;
        step3.style.display = "block";
      }

      if (stepIndicator3) {
        stepIndicator3.classList.add("active");
      }

      if (orderIdText) {
        orderIdText.textContent = order.orderId;
      }

      // Store verified order data for receipt generation
      verifiedReceiptOrder = order;

      // Clear only the checkout attempt associated with the verified paid order.
      const completedAttemptId = order.checkoutAttemptId;

      if (
        typeof completedAttemptId === "string" &&
        completedAttemptId.length > 0
      ) {
        for (const storage of [localStorage, sessionStorage]) {
          if (
            storage.getItem("dazzle_checkout_attempt_id") === completedAttemptId
          ) {
            storage.removeItem("dazzle_checkout_attempt_id");
            storage.removeItem("dazzle_checkout_fingerprint");
          }
        }
      }

      // Refresh the cart count after verified payment confirmation.
      try {
        const remainingCart = await loadCart(user.uid);

        if (cartCount) {
          cartCount.textContent = remainingCart.length;
        }
      } catch (cartError) {
        console.error("Failed to refresh cart after payment:", cartError);
      }

      console.log("Verified paid order:", order.orderId);
    } catch (error) {
      console.error("Payment verification failed:", error);
      alert("Unable to verify your payment right now. Please try again later.");
    } finally {
      isVerifyingPayment = false;
    }
  };

  // Verify payments after returning from Stripe.
  if (paymentResult === "success" || paymentResult === "return") {
    if (
      typeof stripeSessionId === "string" &&
      /^cs_(test_|live_)[A-Za-z0-9]+$/.test(stripeSessionId)
    ) {
      verifyReturnedPayment(stripeSessionId);
    } else {
      console.error("Invalid Stripe Session ID in payment return URL.");
      alert("Unable to verify this payment. Please check your order history.");
    }
  }

  // Checkout remains disabled until sandbox testing is authorized
  const checkoutEnabled = true;

  // Control the payment button using the checkout safety switch
  payBtn.disabled = !checkoutEnabled;

  let isPlacingOrder = false;
  // Only a Firestore-verified paid order can generate a receipt
  let verifiedReceiptOrder = null;

  payBtn.addEventListener("click", async function () {
    if (!checkoutEnabled || isPlacingOrder) return;

    isPlacingOrder = true;
    payBtn.disabled = true;

    const user = auth.currentUser;

    if (!user) {
      isPlacingOrder = false;
      payBtn.disabled = !checkoutEnabled;
      alert("Please sign in before proceeding to payment.");
      return;
    }

    try {
      const idToken = await user.getIdToken();

      const shippingDetails = {
        name: name.value.trim(),
        email: email.value.trim(),
        phone: phone.value.trim(),
        street: street.value.trim(),
        city: city.value.trim(),
        state: state.value,
        zip: zip.value.trim(),
      };

      // Keep the same attempt ID only for identical checkout details.
      const checkoutAttemptKey = "dazzle_checkout_attempt_id";
      const checkoutFingerprintKey = "dazzle_checkout_fingerprint";

      const checkoutFingerprint = JSON.stringify({
        userId: user.uid,
        cart: cart
          .map((item) => ({
            id: String(item.id),
            quantity:
              Number.isSafeInteger(Number(item.quantity)) &&
              Number(item.quantity) > 0
                ? Number(item.quantity)
                : 1,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        shipping: shippingDetails,
      });

      // Persist the checkout attempt across navigation and browser sessions.
      // The fingerprint includes the authenticated user and checkout details.

      let checkoutAttemptId = localStorage.getItem(checkoutAttemptKey);
      let previousFingerprint = localStorage.getItem(checkoutFingerprintKey);

      // Migrate an existing same-tab checkout attempt once.
      if (!checkoutAttemptId) {
        const sessionAttemptId = sessionStorage.getItem(checkoutAttemptKey);
        const sessionFingerprint = sessionStorage.getItem(
          checkoutFingerprintKey,
        );

        if (sessionAttemptId && sessionFingerprint === checkoutFingerprint) {
          checkoutAttemptId = sessionAttemptId;
          previousFingerprint = sessionFingerprint;

          localStorage.setItem(checkoutAttemptKey, checkoutAttemptId);
          localStorage.setItem(checkoutFingerprintKey, previousFingerprint);
        }
      }

      if (!checkoutAttemptId || previousFingerprint !== checkoutFingerprint) {
        checkoutAttemptId = crypto.randomUUID();

        // Store the fingerprint first, then publish the new attempt ID.
        // Other tabs should treat the ID as the final committed value.
        localStorage.setItem(checkoutFingerprintKey, checkoutFingerprint);
        localStorage.setItem(checkoutAttemptKey, checkoutAttemptId);
      }

      const checkoutRequest = {
        shipping: shippingDetails,
        checkoutAttemptId: checkoutAttemptId,
      };

      // Firebase Checkout endpoint
      // Keep the Pay button disabled until backend deployment and testing
      const checkoutFunctionUrl =
        "https://us-central1-dazzle-crystals.cloudfunctions.net/createCheckoutSession";

      // Send the checkout request securely to Firebase
      const sendCheckoutRequest = async () => {
        if (!checkoutFunctionUrl) {
          throw new Error("Stripe checkout endpoint is not configured yet.");
        }

        const response = await fetch(checkoutFunctionUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(checkoutRequest),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));

          const error = new Error(
            errorData.error || "Unable to start secure checkout.",
          );

          error.code = errorData.code || null;
          error.status = response.status;

          // An existing checkout is still being initialized.
          // Preserve its attempt ID so the customer can retry safely.
          if (error.code === "CHECKOUT_ATTEMPT_PROCESSING") {
            error.message =
              "Your secure checkout is still being prepared. Please wait a few seconds, then click Pay Securely again.";
          }

          // Rotate only when the old attempt is definitively unusable.
          // Never rotate automatically for uncertain or processing states.
          const retryableAttemptCodes = [
            "CHECKOUT_ATTEMPT_CONFLICT",
            "CHECKOUT_SESSION_EXPIRED",
            "CHECKOUT_STRIPE_REJECTED",
            "CHECKOUT_ATTEMPT_FAILED",
            "CHECKOUT_PREVIOUS_RELEASED",
          ];
          if (retryableAttemptCodes.includes(error.code)) {
            // Clear only the attempt associated with this failed request.
            // Another browser tab may have already created a newer attempt.
            const storedAttemptId = localStorage.getItem(checkoutAttemptKey);

            if (storedAttemptId === checkoutRequest.checkoutAttemptId) {
              localStorage.removeItem(checkoutAttemptKey);
              localStorage.removeItem(checkoutFingerprintKey);
            }
          }

          throw error;
        }
        return await response.json();
      };

      // Redirect customer to Stripe's hosted payment page
      // Stripe publishable key will be configured before sandbox testing.
      const stripePublishableKey =
        "pk_test_51UkQvv4jzkTmTOAiLNAFlYj2uRm7QjzgocqzdPwGpMdn61XKUjf5yGuOuzn31DHRUiYVDCaSLMcSjLPdtin3H8sT00Sb7lUezi";

      // Mount Stripe Embedded Checkout inside the payment step.
      let embeddedCheckout = null;

      const mountEmbeddedCheckout = async (checkoutSession) => {
        // A valid Stripe Session ID is required for payment verification.
        if (
          typeof checkoutSession?.sessionId !== "string" ||
          !/^cs_(test_|live_)[A-Za-z0-9]+$/.test(checkoutSession.sessionId)
        ) {
          throw new Error("Valid Stripe Checkout Session ID is missing.");
        }
        if (
          !checkoutSession?.clientSecret ||
          typeof checkoutSession.clientSecret !== "string"
        ) {
          throw new Error("Stripe Embedded Checkout client secret is missing.");
        }

        if (!stripePublishableKey) {
          throw new Error("Stripe publishable key is not configured.");
        }

        if (typeof window.Stripe !== "function") {
          throw new Error("Stripe.js failed to load.");
        }

        const container = document.getElementById("stripe-checkout-container");

        if (!container) {
          throw new Error("Stripe payment container was not found.");
        }

        if (embeddedCheckout) {
          embeddedCheckout.destroy();
          embeddedCheckout = null;
        }

        const stripe = window.Stripe(stripePublishableKey);

        embeddedCheckout = await stripe.initEmbeddedCheckout({
          clientSecret: checkoutSession.clientSecret,

          // Stripe notifies us when Embedded Checkout completes.
          onComplete: async () => {
            console.log("Embedded Checkout completed. Verifying payment...");

            await verifyReturnedPayment(checkoutSession.sessionId);
          },
        });

        embeddedCheckout.mount("#stripe-checkout-container");

        // Stripe's embedded form handles payment submission.
        payBtn.style.display = "none";
      };

      console.log("Firebase authentication successful.");

      // Start Stripe Embedded Checkout when the Pay button is enabled.
      const startStripeCheckout = async () => {
        const checkoutSession = await sendCheckoutRequest();
        await mountEmbeddedCheckout(checkoutSession);
      };

      await startStripeCheckout();
    } catch (error) {
      console.error("Stripe checkout error:", error);

      alert(
        error.message || "Unable to start secure checkout. Please try again.",
      );
    } finally {
      isPlacingOrder = false;
      payBtn.disabled = !checkoutEnabled;
    }
  });

  // =========================
  // RECEIPT PDF
  // =========================

  const receiptBtn = document.getElementById("download-receipt");

  receiptBtn.addEventListener("click", function () {
    if (!verifiedReceiptOrder) {
      alert("A verified payment is required to download a receipt.");
      return;
    }

    generateReceipt(verifiedReceiptOrder);
  });

  function generateReceipt(order) {
    const { jsPDF } = window.jspdf;

    const doc = new jsPDF();

    const logo = new Image();

    logo.onload = function () {
      // =========================
      // PREMIUM HEADER
      // =========================

      doc.setFillColor(0, 0, 0);
      doc.rect(0, 0, 210, 32, "F");

      doc.addImage(logo, "PNG", 8, 4, 120, 24);

      doc.setFillColor(25, 25, 25);
      doc.roundedRect(150, 8, 42, 12, 3, 3, "F");

      doc.setTextColor(255);
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");

      doc.text(order.orderId, 171, 16, {
        align: "center",
      });

      doc.setTextColor(0);

      // =========================
      // ORDER CONFIRMED BADGE
      // =========================

      doc.setFillColor(223, 232, 208);
      doc.roundedRect(14, 42, 42, 8, 4, 4, "F");

      doc.setTextColor(68, 94, 40);
      doc.setFontSize(10);

      doc.text("Order confirmed", 35, 47, {
        align: "center",
      });

      doc.setTextColor(0);

      // =========================
      // ORDER INFO
      // =========================

      const today = order.date || new Date().toLocaleDateString();

      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(120);

      doc.text("DATE", 14, 62);
      doc.text("PAYMENT", 70, 62);
      doc.text("ITEMS", 125, 62);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.setTextColor(0);

      doc.text(today, 14, 71);

      doc.text("Paid via Stripe", 70, 71);

      doc.text(`${order.items.length} pieces`, 125, 71);

      // =========================
      // CUSTOMER INFO
      // =========================

      doc.setFillColor(242, 242, 242);
      doc.roundedRect(14, 82, 182, 38, 4, 4, "F");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(13);
      doc.setTextColor(0);

      // Customer details from the verified Firestore order
      const customer = order.shipping;

      doc.text(customer.name, 20, 94);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(11);
      doc.setTextColor(60);

      doc.text(`${customer.email} · ${customer.phone}`, 20, 103);

      doc.text(
        `${customer.street}, ${customer.city}, ${customer.state} ${customer.zip}`,
        20,
        112,
      );

      doc.setDrawColor(200);
      doc.line(20, 122, 190, 122);

      // =========================
      // ITEMS
      // =========================

      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(110);

      doc.text("PRODUCT", 20, 135);
      doc.text("QTY", 145, 135);
      doc.text("PRICE", 170, 135);

      doc.setDrawColor(215);
      doc.line(20, 140, 190, 140);

      let y = 152;

      order.items.forEach((item) => {
        if (y > 255) {
          doc.addPage();

          y = 30;

          doc.setFont("helvetica", "normal");
          doc.setFontSize(10);
          doc.setTextColor(110);

          doc.text("PRODUCT", 20, y);
          doc.text("QTY", 145, y);
          doc.text("PRICE", 170, y);

          doc.setDrawColor(215);
          doc.line(20, y + 5, 190, y + 5);

          y += 18;
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(12);
        doc.setTextColor(0);

        doc.text(item.name, 20, y);

        doc.setFont("helvetica", "normal");

        doc.text("1", 148, y);

        doc.text(`$${item.price}`, 170, y);

        doc.setDrawColor(235);
        doc.line(20, y + 6, 190, y + 6);

        y += 16;
      });

      y += 10;

      // Reserve enough space for totals, delivery note, and footer

      if (y > 175) {
        doc.addPage();
        y = 30;
      }

      // =========================
      // WATERMARK
      // =========================

      doc.setTextColor(252);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(38);

      doc.text("DAZZLE", 85, 205, {
        angle: 35,
      });

      doc.setTextColor(0);
      doc.setFontSize(12);

      // =========================
      // TOTALS
      // =========================

      doc.setFont("helvetica", "normal");
      doc.setFontSize(13);
      doc.setTextColor(40);

      doc.text("Subtotal", 20, y);
      doc.text(`$${order.subtotal.toFixed(2)}`, 168, y);

      y += 12;

      doc.text("Delivery", 20, y);
      doc.text(`$${order.delivery.toFixed(2)}`, 168, y);

      y += 18;

      doc.setFillColor(0, 0, 0);
      doc.roundedRect(14, y - 10, 182, 22, 4, 4, "F");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(18);
      doc.setTextColor(255);

      doc.text("Total", 20, y + 3);

      doc.text(`$${order.total.toFixed(2)}`, 168, y + 3);

      doc.setTextColor(0);

      y += 22;

      // =========================
      // DELIVERY NOTE
      // =========================

      doc.setFont("helvetica", "normal");
      doc.setFontSize(11);
      doc.setTextColor(70);

      doc.text("Estimated Delivery: 3-5 Business Days", 20, y);

      y += 18;

      // =========================
      // FOOTER
      // =========================

      doc.setDrawColor(225);
      doc.line(0, y - 4, 210, y - 4);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(12);
      doc.setTextColor(70);

      y += 10;

      doc.text("Thank you for shopping with Dazzle Crystals", 105, y, {
        align: "center",
      });

      doc.setFontSize(10);
      doc.setTextColor(150);

      y += 8;

      doc.text("Crafted with elegance", 105, y, {
        align: "center",
      });

      // =========================
      // SAVE PDF
      // =========================

      doc.save(`Receipt-${order.orderId}.pdf`);
    };

    logo.src = "images/ReceiptLogo.png";
  }
});
