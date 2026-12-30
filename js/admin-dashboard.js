import { auth, db } from "./firebase.js";

import {
  collection,
  collectionGroup,
  getDocs,
  getDoc,
  doc,
  updateDoc,
  runTransaction,
  deleteDoc,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";

import {
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";

import {
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL,
  deleteObject,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-storage.js";

const storage = getStorage(auth.app);
// PRODUCT COVER PREVIEWS — ADD PRODUCT
function updateAddProductCoverPreviews(imageUrl) {
  const featuredPreview = document.getElementById("add-featured-cover-preview");

  const shopPreview = document.getElementById("add-shop-cover-preview");

  if (!featuredPreview || !shopPreview) return;

  const previews = [
    [featuredPreview, "Featured Cover Preview"],
    [shopPreview, "Shop Cover Preview"],
  ];

  previews.forEach(([container, placeholder]) => {
    container.replaceChildren();

    if (!imageUrl) {
      container.textContent = placeholder;
      return;
    }

    const image = document.createElement("img");

    image.src = imageUrl;
    image.alt = placeholder;

    image.style.width = "100%";
    image.style.height = "100%";
    image.style.objectFit = "contain";
    image.style.objectPosition = "center";

    container.appendChild(image);
  });
}

// OPEN FEATURED CRYSTALS COVER EDITOR
const featuredCoverButton = document.getElementById("add-edit-featured-cover");

const coverModal = document.getElementById("product-cover-modal");

const coverModalTitle = document.getElementById("cover-modal-title");

const coverCancelButton = document.getElementById("cover-cancel-button");

// OPEN PRODUCT LISTINGS COVER EDITOR
const shopCoverButton = document.getElementById("add-edit-shop-cover");

shopCoverButton.addEventListener("click", () => {
  const shopPreview = document.getElementById("add-shop-cover-preview");

  const previewImage = shopPreview.querySelector("img");

  if (!previewImage) {
    alert("Please upload a product image first.");
    return;
  }

  const editorViewport = document.getElementById("cover-editor-viewport");

  editorViewport.replaceChildren();

  const editorImage = document.createElement("img");

  // Always edit the original Main Image, not the previously cropped cover
  editorImage.src = previewUrls[0];
  editorImage.alt = "Product Listings Cover";

  editorImage.style.width = "100%";
  editorImage.style.height = "100%";
  editorImage.style.objectFit = "contain";
  editorImage.style.objectPosition = "center";
  editorImage.style.display = "block";
  editorImage.style.userSelect = "none";
  editorImage.draggable = false;

  editorViewport.appendChild(editorImage);

  // Restore previously saved Product Listings cover adjustments
  coverOffsetX = shopCoverSettings.offsetX;
  coverOffsetY = shopCoverSettings.offsetY;
  coverZoomSlider.value = String(shopCoverSettings.zoom);

  updateCoverEditorTransform();

  activeCoverType = "shop";

  coverModalTitle.textContent = "Edit Cover — Product Listings";
  coverModal.hidden = false;
});

featuredCoverButton.addEventListener("click", () => {
  const featuredPreview = document.getElementById("add-featured-cover-preview");

  const previewImage = featuredPreview.querySelector("img");

  if (!previewImage) {
    alert("Please upload a product image first.");
    return;
  }

  const editorViewport = document.getElementById("cover-editor-viewport");

  editorViewport.replaceChildren();

  const editorImage = document.createElement("img");

  // Always edit the original Main Image, not the previously cropped cover
  editorImage.src = previewUrls[0];
  editorImage.alt = "Product cover editing preview";

  editorImage.style.width = "100%";
  editorImage.style.height = "100%";
  editorImage.style.objectFit = "contain";
  editorImage.style.objectPosition = "center";
  editorImage.style.display = "block";
  editorImage.style.userSelect = "none";
  editorImage.draggable = false;

  editorViewport.appendChild(editorImage);

  // Restore previously saved Featured Crystals adjustments
  coverOffsetX = featuredCoverSettings.offsetX;
  coverOffsetY = featuredCoverSettings.offsetY;
  coverZoomSlider.value = String(featuredCoverSettings.zoom);

  updateCoverEditorTransform();

  activeCoverType = "featured";

  coverModalTitle.textContent = "Edit Cover — Featured Crystals";
  coverModal.hidden = false;
});

// PRODUCT COVER EDITOR — ZOOM FUNCTIONALITY
const coverZoomSlider = document.getElementById("cover-zoom-slider");

// PRODUCT COVER EDITOR — ZOOM AND DRAG
const coverEditorViewport = document.getElementById("cover-editor-viewport");

// Remember the Featured Crystals cover adjustments
let featuredCoverSettings = {
  offsetX: 0,
  offsetY: 0,
  zoom: 1,
};

// Remember Product Listings cover adjustments separately
let shopCoverSettings = {
  offsetX: 0,
  offsetY: 0,
  zoom: 1,
};

let activeCoverType = "featured";

let coverOffsetX = 0;
let coverOffsetY = 0;
let coverDragging = false;
let coverLastX = 0;
let coverLastY = 0;

function updateCoverEditorTransform() {
  const editorImage = coverEditorViewport.querySelector("img");

  if (!editorImage) return;

  const zoomLevel = Number(coverZoomSlider.value);

  editorImage.style.transform = `translate(${coverOffsetX}px, ${coverOffsetY}px) scale(${zoomLevel})`;

  editorImage.style.transformOrigin = "center center";
}

coverZoomSlider.addEventListener("input", updateCoverEditorTransform);

coverEditorViewport.addEventListener("pointerdown", (event) => {
  if (!coverEditorViewport.querySelector("img")) return;

  coverDragging = true;
  coverLastX = event.clientX;
  coverLastY = event.clientY;

  coverEditorViewport.setPointerCapture(event.pointerId);
  coverEditorViewport.style.cursor = "grabbing";
});

coverEditorViewport.addEventListener("pointermove", (event) => {
  if (!coverDragging) return;

  coverOffsetX += event.clientX - coverLastX;
  coverOffsetY += event.clientY - coverLastY;

  coverLastX = event.clientX;
  coverLastY = event.clientY;

  updateCoverEditorTransform();
});

function stopCoverDragging() {
  coverDragging = false;
  coverEditorViewport.style.cursor = "grab";
}

coverEditorViewport.addEventListener("pointerup", stopCoverDragging);
coverEditorViewport.addEventListener("pointercancel", stopCoverDragging);
// CLOSE PRODUCT COVER EDITOR
coverCancelButton.addEventListener("click", () => {
  coverDragging = false;
  coverModal.hidden = true;
});
// PRODUCT COVER EDITOR — RESET IMAGE POSITION AND ZOOM
const coverResetButton = document.getElementById("cover-reset-button");

coverResetButton.addEventListener("click", () => {
  // Restore original image position
  coverOffsetX = 0;
  coverOffsetY = 0;

  // Restore original zoom
  coverZoomSlider.value = "1";

  // Apply the reset
  updateCoverEditorTransform();
});

// SAVE FEATURED COVER — TEMPORARY PREVIEW
const coverSaveButton = document.getElementById("cover-save-button");

// PRODUCT COVER EDITOR — CAPTURE CROPPED IMAGE
function createCoverCanvas() {
  const editorImage = coverEditorViewport.querySelector("img");

  if (!editorImage || !editorImage.complete || !editorImage.naturalWidth) {
    return null;
  }

  const viewportWidth = coverEditorViewport.clientWidth;
  const viewportHeight = coverEditorViewport.clientHeight;

  if (!viewportWidth || !viewportHeight) return null;

  const canvas = document.createElement("canvas");

  // Match the editor's aspect ratio
  canvas.width = 800;
  canvas.height = Math.round((800 * viewportHeight) / viewportWidth);

  const ctx = canvas.getContext("2d");

  if (!ctx) return null;

  const zoom = Number(coverZoomSlider.value);

  // Calculate how object-fit: contain displays the original image
  const fitScale = Math.min(
    viewportWidth / editorImage.naturalWidth,
    viewportHeight / editorImage.naturalHeight,
  );

  const imageWidth = editorImage.naturalWidth * fitScale;
  const imageHeight = editorImage.naturalHeight * fitScale;

  const outputScale = canvas.width / viewportWidth;

  // Match the editor's background
  ctx.fillStyle = "#333";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Apply the same zoom and drag adjustments
  ctx.translate(
    (viewportWidth / 2 + coverOffsetX) * outputScale,
    (viewportHeight / 2 + coverOffsetY) * outputScale,
  );

  ctx.scale(zoom * outputScale, zoom * outputScale);

  // Draw the original photograph at its adjusted position
  ctx.drawImage(
    editorImage,
    -imageWidth / 2,
    -imageHeight / 2,
    imageWidth,
    imageHeight,
  );

  return canvas;
}

// SAVE COVER — FEATURED OR PRODUCT LISTINGS
coverSaveButton.addEventListener("click", () => {
  const editorImage = coverEditorViewport.querySelector("img");

  if (!editorImage) return;

  // Generate the actual cropped cover image
  const coverCanvas = createCoverCanvas();

  if (!coverCanvas) {
    alert("Unable to capture the cover image. Please try again.");
    return;
  }

  // Convert the cropped image into a temporary image URL
  const croppedCoverUrl = coverCanvas.toDataURL("image/png");

  const isFeatured = activeCoverType === "featured";

  const preview = document.getElementById(
    isFeatured ? "add-featured-cover-preview" : "add-shop-cover-preview",
  );

  const savedImage = document.createElement("img");

  savedImage.src = croppedCoverUrl;
  savedImage.alt = isFeatured
    ? "Featured Crystals Cover"
    : "Product Listings Cover";

  savedImage.style.width = "100%";
  savedImage.style.height = "100%";
  savedImage.style.objectFit = "contain";
  savedImage.style.objectPosition = "center";
  savedImage.style.display = "block";

  const scaleX = coverEditorViewport.clientWidth
    ? preview.clientWidth / coverEditorViewport.clientWidth
    : 1;

  const scaleY = coverEditorViewport.clientHeight
    ? preview.clientHeight / coverEditorViewport.clientHeight
    : 1;

  // The image is already cropped, so don't apply zoom twice
  savedImage.style.transform = "none";

  savedImage.style.transformOrigin = "center center";

  preview.replaceChildren(savedImage);

  const settings = {
    offsetX: coverOffsetX,
    offsetY: coverOffsetY,
    zoom: Number(coverZoomSlider.value),
  };

  if (isFeatured) {
    featuredCoverSettings = settings;
  } else {
    shopCoverSettings = settings;
  }

  coverDragging = false;
  coverModal.hidden = true;
});

const dashboard = document.getElementById("dashboard");
console.log("Dashboard JS loaded successfully!");
const logoutButton = document.getElementById("admin-logout");

onAuthStateChanged(auth, async (user) => {
  console.log("Firebase auth state:", user ? "Logged in" : "Not logged in");

  try {
    // No logged-in user
    if (!user) {
      window.location.replace("./admin-login.html");
      return;
    }

    // Verify latest admin permissions
    const tokenResult = await user.getIdTokenResult(true);
    console.log("Admin claim:", tokenResult.claims.admin);

    if (tokenResult.claims.admin !== true) {
      await signOut(auth);
      window.location.replace("./admin-login.html");
      return;
    }

    // Authorized admin: show dashboard
    dashboard.hidden = false;

    // Load products only after admin verification
    await loadAdminProducts();

    // Load customer orders after admin verification
    await loadAdminOrders();
  } catch (error) {
    console.error("Admin verification failed:", error);
    dashboard.hidden = true;
    window.location.replace("./admin-login.html");
  }
});

// Admin logout
logoutButton.addEventListener("click", async () => {
  try {
    await signOut(auth);
    window.location.replace("./admin-login.html");
  } catch (error) {
    console.error("Logout failed:", error);
    alert("Unable to log out. Please try again.");
  }
});

async function loadAdminProducts() {
  const productsList = document.getElementById("products-list");
  const totalProducts = document.getElementById("total-products");
  const productsMessage = document.getElementById("products-message");
  const productsTable = document.getElementById("products-table");

  // Product Inventory pagination
  const productsPerPage = 5;
  let currentProductPage = 1;

  const paginationContainer = document.getElementById("inventory-pagination");
  const pageInfo = document.getElementById("inventory-page-info");
  const pageButtons = document.getElementById("inventory-page-buttons");

  function displayProductPage() {
    const rows = Array.from(productsList.children);
    const totalPages = Math.ceil(rows.length / productsPerPage);

    if (currentProductPage > totalPages) {
      currentProductPage = Math.max(1, totalPages);
    }

    const startIndex = (currentProductPage - 1) * productsPerPage;
    const endIndex = startIndex + productsPerPage;

    rows.forEach((row, index) => {
      row.hidden = index < startIndex || index >= endIndex;
    });

    pageInfo.textContent = rows.length
      ? `Showing ${startIndex + 1}–${Math.min(endIndex, rows.length)} of ${rows.length} products`
      : "No products found.";

    pageButtons.replaceChildren();

    if (totalPages <= 1) {
      paginationContainer.hidden = true;
      return;
    }

    paginationContainer.hidden = false;

    function createPageButton(label, page, disabled = false) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = disabled;

      button.style.background = page === currentProductPage ? "#222" : "#eee";
      button.style.color = page === currentProductPage ? "#fff" : "#222";

      button.addEventListener("click", () => {
        currentProductPage = page;
        displayProductPage();
      });

      pageButtons.appendChild(button);
    }

    createPageButton(
      "Previous",
      currentProductPage - 1,
      currentProductPage === 1,
    );

    for (let page = 1; page <= totalPages; page++) {
      createPageButton(String(page), page);
    }

    createPageButton(
      "Next",
      currentProductPage + 1,
      currentProductPage === totalPages,
    );
  }

  try {
    const snapshot = await getDocs(collection(db, "products"));

    totalProducts.textContent = snapshot.size;
    productsList.replaceChildren();

    snapshot.forEach((productDoc) => {
      const product = productDoc.data();

      const row = document.createElement("tr");

      // 1. Product image
      const imageCell = document.createElement("td");
      const image = document.createElement("img");

      image.src = product.image
        ? new URL(product.image, window.location.href).href
        : "";

      image.alt = product.name ?? "Crystal product";
      image.width = 65;
      image.height = 65;
      image.style.objectFit = "cover";
      image.style.borderRadius = "6px";

      imageCell.appendChild(image);
      row.appendChild(imageCell);

      // 2. Product information
      const values = [
        product.name ?? productDoc.id,
        product.price ?? "N/A",
        product.stock ?? "N/A",
        product.collection ?? "N/A",
      ];

      values.forEach((value) => {
        const cell = document.createElement("td");
        cell.textContent = String(value);
        row.appendChild(cell);
      });

      // 3. Actions column
      const actionCell = document.createElement("td");

      const editButton = document.createElement("button");
      editButton.textContent = "Edit";
      editButton.type = "button";
      editButton.style.background = "#222";
      editButton.style.color = "#fff";
      editButton.style.padding = "8px 14px";

      editButton.addEventListener("click", () => {
        openEditProduct(productDoc.id, product);
      });

      // Create Delete button
      const deleteButton = document.createElement("button");

      deleteButton.textContent = "Delete";
      deleteButton.type = "button";
      deleteButton.style.background = "#c0392b";
      deleteButton.style.color = "#fff";
      deleteButton.style.padding = "8px 14px";
      deleteButton.style.marginLeft = "8px";

      // Handle Delete click
      deleteButton.addEventListener("click", async () => {
        const confirmed = confirm(
          "Remove this image now?\n\n" +
            "This action will immediately update the product in Firestore.\n\n" +
            "IMPORTANT: Any unsaved changes to the product form " +
            "(name, price, stock, category, or description) will be lost.\n\n" +
            "Click OK to continue or Cancel to keep editing.",
        );

        if (!confirmed) return;

        deleteButton.disabled = true;
        deleteButton.textContent = "Deleting...";

        try {
          const productRef = doc(db, "products", productDoc.id);

          // Collect all images associated with this product
          const imageUrls = [
            product.image,
            ...(Array.isArray(product.gallery) ? product.gallery : []),
          ].filter((url) => isFirebaseStorageImage(url));

          const uniqueImageUrls = [...new Set(imageUrls)];

          // Check whether other products use these images
          const allProducts = await getDocs(collection(db, "products"));

          const sharedImageUrls = new Set();

          allProducts.forEach((otherDoc) => {
            if (otherDoc.id === productDoc.id) return;

            const otherProduct = otherDoc.data();

            const otherImages = [
              otherProduct.image,
              ...(Array.isArray(otherProduct.gallery)
                ? otherProduct.gallery
                : []),
            ];

            otherImages.forEach((url) => {
              if (uniqueImageUrls.includes(url)) {
                sharedImageUrls.add(url);
              }
            });
          });

          // Delete the product document from Firestore
          await deleteDoc(productRef);

          // Delete only images that are not shared
          for (const imageUrl of uniqueImageUrls) {
            if (sharedImageUrls.has(imageUrl)) continue;

            try {
              await deleteObject(ref(storage, imageUrl));
              console.log("Deleted Storage image:", imageUrl);
            } catch (storageError) {
              console.error("Image cleanup failed:", storageError);
            }
          }

          // Close the edit form if this product was being edited
          if (editingProductId === productDoc.id) {
            editingProductId = null;
            editForm.reset();
            editSection.hidden = true;
          }

          alert("Product deleted successfully!");

          await loadAdminProducts();
        } catch (error) {
          console.error("Error deleting product:", error);
          alert("Unable to delete product: " + error.message);

          deleteButton.disabled = false;
          deleteButton.textContent = "Delete";
        }
      });

      // Add both buttons to the Actions column
      actionCell.appendChild(editButton);
      actionCell.appendChild(deleteButton);

      row.appendChild(actionCell);

      // 4. Add completed row
      productsList.appendChild(row);
    });

    productsTable.hidden = snapshot.empty;
    productsMessage.textContent = snapshot.empty ? "No products found." : "";

    // Activate Product Inventory pagination
    displayProductPage();
  } catch (error) {
    console.error("Error loading products:", error);
    productsMessage.textContent = "Unable to load products.";
    totalProducts.textContent = "—";
  }
}

const editSection = document.getElementById("edit-product-section");
const editForm = document.getElementById("edit-product-form");
const cancelEditButton = document.getElementById("cancel-edit");

let editingProductId = null;
let imagesMarkedForRemoval = new Set();
let selectedSavedMainImage = null;
let editImageOrder = [];

function getEditFileKey(file) {
  return file.name + "_" + file.size + "_" + file.lastModified;
}

function refreshEditImageOrder() {
  const container = document.getElementById("edit-all-images-container");

  const mainKey = selectedMainEditImage
    ? selectedMainEditImage.name +
      "_" +
      selectedMainEditImage.size +
      "_" +
      selectedMainEditImage.lastModified
    : selectedSavedMainImage;

  // Remove stale keys for newly deleted images.
  const cards = [...container.querySelectorAll(".edit-image-card")];
  const availableKeys = new Set(cards.map((card) => card.dataset.imageKey));

  editImageOrder = editImageOrder.filter((key) => availableKeys.has(key));

  // The selected Main Image must always be first.
  const mainIndex = editImageOrder.indexOf(mainKey);

  if (mainIndex > 0) {
    editImageOrder.splice(mainIndex, 1);
    editImageOrder.unshift(mainKey);
  }

  editImageOrder.forEach((key, index) => {
    const card = cards.find((element) => element.dataset.imageKey === key);
    if (!card) return;

    card.style.order = String(index);
    card.draggable = index !== 0 && !imagesMarkedForRemoval.has(key);

    card.style.cursor = card.draggable ? "grab" : "default";

    const caption = card.querySelector(".edit-image-caption");

    if (caption) {
      caption.textContent =
        index === 0
          ? "Image 1 — Main Image"
          : `Image ${index + 1} — Gallery Image`;
    }
  });
}

let draggedEditImageKey = null;

function enableEditImageDragging(wrapper) {
  wrapper.addEventListener("dragstart", (event) => {
    if (!wrapper.draggable) {
      event.preventDefault();
      return;
    }

    draggedEditImageKey = wrapper.dataset.imageKey;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedEditImageKey);
    wrapper.style.opacity = "0.5";
  });

  wrapper.addEventListener("dragover", (event) => {
    if (
      !draggedEditImageKey ||
      !wrapper.draggable ||
      draggedEditImageKey === wrapper.dataset.imageKey
    ) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    wrapper.style.outline = "2px dashed #166534";
  });

  wrapper.addEventListener("dragleave", () => {
    wrapper.style.outline = "none";
  });

  wrapper.addEventListener("drop", (event) => {
    event.preventDefault();
    wrapper.style.outline = "none";

    const fromIndex = editImageOrder.indexOf(draggedEditImageKey);
    const toIndex = editImageOrder.indexOf(wrapper.dataset.imageKey);

    // Position 1 is reserved for Main Image.
    if (fromIndex <= 0 || toIndex <= 0 || fromIndex === toIndex) {
      return;
    }

    const [movedImage] = editImageOrder.splice(fromIndex, 1);
    editImageOrder.splice(toIndex, 0, movedImage);

    refreshEditImageOrder();
  });

  wrapper.addEventListener("dragend", () => {
    wrapper.style.opacity = "1";
    wrapper.style.outline = "none";
    draggedEditImageKey = null;

    document.querySelectorAll(".edit-image-card").forEach((card) => {
      card.style.outline = "none";
    });
  });
}

function refreshEditMainButtons() {
  // Update saved-image Main buttons
  document
    .querySelectorAll("#edit-gallery-preview [data-main-image-url]")
    .forEach((button) => {
      const isMain =
        selectedMainEditImage === null &&
        selectedSavedMainImage === button.dataset.mainImageUrl;

      button.textContent = isMain ? "★ Selected Main" : "☆ Set as Main";

      button.style.background = isMain ? "#166534" : "#222";
      button.disabled = isMain;

      // Remove the old border-based Main indicator
      const card = button.closest(".edit-image-card");

      if (card) {
        card.style.outline = "none";
        const caption = card.querySelector(".edit-image-caption");
        if (caption) {
          caption.textContent = "Saved Image";
          caption.style.color = "#555";
        }
      }
    });

  // Update new-image Main buttons
  document
    .querySelectorAll("#edit-new-images-preview [data-new-main-index]")
    .forEach((button) => {
      const index = Number(button.dataset.newMainIndex);

      const isMain =
        selectedMainEditImage !== null &&
        selectedMainEditImage === selectedEditImages[index];

      button.textContent = isMain ? "★ Selected Main" : "☆ Set as Main";

      button.style.background = isMain ? "#166534" : "#222";
      button.disabled = isMain;

      const card = button.closest(".edit-image-card");

      if (card) {
        card.style.outline = "none";
        const caption = card.querySelector(".edit-image-caption");
        if (caption) {
          caption.textContent = `New Image ${index + 1}`;
          caption.style.color = "#555";
        }
      }
    });
  refreshEditImageOrder();
}

function openEditProduct(productId, product) {
  editingProductId = productId;
  imagesMarkedForRemoval = new Set();
  selectedSavedMainImage = product.image;
  selectedEditImages = [];
  selectedMainEditImage = null;
  renderNewEditImages();

  // Display all saved gallery images
  const galleryPreview = document.getElementById("edit-gallery-preview");

  galleryPreview.replaceChildren();

  const galleryImages = Array.isArray(product.gallery) ? product.gallery : [];

  const allImages = [product.image, ...galleryImages].filter(
    (url, index, array) =>
      typeof url === "string" &&
      url.trim() !== "" &&
      array.indexOf(url) === index,
  );
  editImageOrder = [...allImages];

  allImages.forEach((imageUrl, index) => {
    const wrapper = document.createElement("div");
    wrapper.style.position = "relative";
    wrapper.style.width = "160px";
    wrapper.classList.add("edit-image-card");
    wrapper.dataset.imageKey = imageUrl;
    enableEditImageDragging(wrapper);

    const img = document.createElement("img");
    img.src = new URL(imageUrl, window.location.href).href;
    img.alt = `Saved product image ${index + 1}`;
    img.style.width = "160px";
    img.style.height = "160px";
    img.style.objectFit = "cover";
    img.style.borderRadius = "8px";

    const caption = document.createElement("p");
    caption.classList.add("edit-image-caption");
    caption.textContent = `Saved Image ${index + 1}`;

    const mainButton = document.createElement("button");

    mainButton.type = "button";
    mainButton.textContent = index === 0 ? "★ Current Main" : "☆ Set as Main";

    mainButton.style.background = index === 0 ? "#166534" : "#222";
    mainButton.style.color = "white";
    mainButton.style.padding = "8px 10px";
    mainButton.style.fontSize = "12px";
    mainButton.style.borderRadius = "6px";
    mainButton.style.marginTop = "5px";

    mainButton.addEventListener("click", () => {
      selectedSavedMainImage = imageUrl;
      selectedMainEditImage = null;

      refreshEditMainButtons();
    });
    mainButton.dataset.mainImageUrl = imageUrl;

    const removeButton = document.createElement("button");

    removeButton.type = "button";
    removeButton.textContent = "×";
    removeButton.title = "Remove saved image";

    removeButton.style.position = "absolute";
    removeButton.style.top = "6px";
    removeButton.style.right = "6px";
    removeButton.style.background = "#dc2626";
    removeButton.style.color = "#fff";
    removeButton.style.border = "none";
    removeButton.style.borderRadius = "50%";
    removeButton.style.width = "28px";
    removeButton.style.height = "28px";
    removeButton.style.padding = "0";
    removeButton.style.fontSize = "20px";
    removeButton.style.cursor = "pointer";

    removeButton.addEventListener("click", () => {
      const isMarked = imagesMarkedForRemoval.has(imageUrl);

      if (
        !isMarked &&
        selectedMainEditImage === null &&
        selectedSavedMainImage === imageUrl
      ) {
        alert("Choose another Main Image before removing this one.");
        return;
      }

      if (isMarked) {
        // Clicking again cancels the removal
        imagesMarkedForRemoval.delete(imageUrl);

        wrapper.style.opacity = "1";
        img.style.filter = "none";
        removeButton.textContent = "×";
        removeButton.title = "Mark image for removal";
        caption.style.textDecoration = "none";
      } else {
        // Mark this image for removal
        imagesMarkedForRemoval.add(imageUrl);

        wrapper.style.opacity = "0.45";
        img.style.filter = "grayscale(100%)";
        removeButton.textContent = "↶";
        removeButton.title = "Undo removal";
        caption.style.textDecoration = "line-through";
      }
      refreshEditImageOrder();
    });

    wrapper.appendChild(img);
    wrapper.appendChild(removeButton);
    wrapper.appendChild(caption);
    wrapper.appendChild(mainButton);

    galleryPreview.appendChild(wrapper);
  });
  refreshEditMainButtons();

  // Clear the previously selected image
  editImageInput.value = "";

  if (editPreviewUrl) {
    URL.revokeObjectURL(editPreviewUrl);
    editPreviewUrl = null;
  }

  // Hide the replacement-image preview until a new file is selected
  editImagePreview.removeAttribute("src");
  editImagePreview.hidden = true;

  document.getElementById("new-edit-image-label").hidden = true;

  document.getElementById("edit-name").value = product.name ?? "";

  document.getElementById("edit-price").value = product.price ?? 0;

  document.getElementById("edit-stock").value = product.stock ?? 0;

  document.getElementById("edit-category").value = product.collection ?? "";

  document.getElementById("edit-description").value = product.description ?? "";

  editSection.hidden = false;
  editSection.scrollIntoView({ behavior: "smooth" });

  refreshEditImageOrder();
}

cancelEditButton.addEventListener("click", () => {
  editingProductId = null;
  editForm.reset();
  editSection.hidden = true;
});

editForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (!editingProductId) return;

  const saveButton = document.getElementById("save-product");

  const name = document.getElementById("edit-name").value.trim();
  const price = Number(document.getElementById("edit-price").value);
  const stock = Number(document.getElementById("edit-stock").value);
  const category = document.getElementById("edit-category").value.trim();
  const description = document.getElementById("edit-description").value.trim();

  if (
    !name ||
    !category ||
    !Number.isFinite(price) ||
    price < 0 ||
    !Number.isSafeInteger(stock) ||
    stock < 0
  ) {
    alert("Please enter valid product details.");
    return;
  }

  const newFiles = [...selectedEditImages];
  const newFileMap = new Map(
    newFiles.map((file) => [getEditFileKey(file), file]),
  );

  // Validate every new image before uploading anything.
  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

  if (
    newFiles.some(
      (file) =>
        !allowedTypes.includes(file.type) || file.size >= 5 * 1024 * 1024,
    )
  ) {
    alert("Each image must be JPG, PNG, or WebP and smaller than 5 MB.");
    return;
  }

  const selectedMainKey = selectedMainEditImage
    ? getEditFileKey(selectedMainEditImage)
    : selectedSavedMainImage;

  // Preserve the exact order chosen in the gallery.
  const orderedKeys = editImageOrder.filter(
    (key) => !imagesMarkedForRemoval.has(key),
  );

  if (orderedKeys.length === 0 || !orderedKeys.includes(selectedMainKey)) {
    alert("Choose a valid Main Image and keep at least one image.");
    return;
  }

  // Main Image must always be the first gallery entry.
  const finalKeys = [
    selectedMainKey,
    ...orderedKeys.filter((key) => key !== selectedMainKey),
  ];

  saveButton.disabled = true;
  saveButton.textContent = "Saving...";

  const uploadedRefs = [];
  let firestoreSaved = false;

  try {
    const productRef = doc(db, "products", editingProductId);
    const existingProduct = await getDoc(productRef);

    if (!existingProduct.exists()) {
      throw new Error("Product no longer exists.");
    }

    const productData = existingProduct.data();

    const existingImages = [
      productData.image,
      ...(Array.isArray(productData.gallery) ? productData.gallery : []),
    ].filter(
      (url, index, array) =>
        typeof url === "string" &&
        url.trim() !== "" &&
        array.indexOf(url) === index,
    );

    // Prevent overwriting gallery changes made in another session.
    const savedKeys = editImageOrder.filter((key) => !newFileMap.has(key));

    if (
      existingImages.length !== savedKeys.length ||
      !existingImages.every((url) => savedKeys.includes(url))
    ) {
      throw new Error(
        "This product's images changed since you opened it. " +
          "Cancel and reopen Edit Product before saving.",
      );
    }

    // Upload all new images, not just the first one.
    const uploadedUrls = new Map();

    for (const file of newFiles) {
      const fileKey = getEditFileKey(file);

      if (!finalKeys.includes(fileKey)) continue;

      const extension =
        file.type === "image/png"
          ? "png"
          : file.type === "image/webp"
            ? "webp"
            : "jpg";

      const imageRef = ref(
        storage,
        `products/${crypto.randomUUID()}.${extension}`,
      );

      saveButton.textContent = `Uploading image ${uploadedUrls.size + 1}...`;

      await uploadBytes(imageRef, file, {
        contentType: file.type,
      });

      // Track uploaded files for cleanup if saving fails.
      uploadedRefs.push(imageRef);

      const downloadUrl = await getDownloadURL(imageRef);
      uploadedUrls.set(fileKey, downloadUrl);
    }

    // Convert the ordered gallery keys into real image URLs.
    const finalGallery = finalKeys.map((key) => uploadedUrls.get(key) ?? key);

    if (
      finalGallery.some(
        (url) =>
          typeof url !== "string" ||
          (!existingImages.includes(url) &&
            ![...uploadedUrls.values()].includes(url)),
      )
    ) {
      throw new Error("Unable to resolve an image in the gallery.");
    }

    saveButton.textContent = "Saving to Firestore...";

    // Recheck the gallery inside a transaction before writing.
    await runTransaction(db, async (transaction) => {
      const latestSnapshot = await transaction.get(productRef);

      if (!latestSnapshot.exists()) {
        throw new Error("Product no longer exists.");
      }

      const latestData = latestSnapshot.data();

      // Protect inventory already reserved by active checkouts.
      const reservedStock =
        latestData.reservedStock === undefined ? 0 : latestData.reservedStock;

      if (!Number.isSafeInteger(reservedStock) || reservedStock < 0) {
        throw new Error(
          "Invalid inventory reservation. Please contact support.",
        );
      }

      if (stock < reservedStock) {
        throw new Error(
          `Stock cannot be lower than the reserved quantity (${reservedStock}).`,
        );
      }

      const latestImages = [
        latestData.image,
        ...(Array.isArray(latestData.gallery) ? latestData.gallery : []),
      ].filter(
        (url, index, array) =>
          typeof url === "string" &&
          url.trim() !== "" &&
          array.indexOf(url) === index,
      );

      if (
        latestImages.length !== existingImages.length ||
        !latestImages.every((url) => existingImages.includes(url))
      ) {
        throw new Error(
          "Product images changed during saving. Reopen Edit Product.",
        );
      }

      transaction.update(productRef, {
        name,
        price,
        stock,
        collection: category,
        description,
        image: finalGallery[0],
        gallery: finalGallery,
      });
    });

    firestoreSaved = true;

    // Firestore now references the correct images.
    // Clean up saved images removed from this product.
    const removedUrls = existingImages.filter(
      (url) => !finalGallery.includes(url),
    );

    const cleanupFailures = [];

    for (const imageUrl of removedUrls) {
      try {
        await deleteUnusedProductImage(imageUrl);
      } catch (error) {
        console.error("Storage cleanup failed:", imageUrl, error);
        cleanupFailures.push(imageUrl);
      }
    }

    // Clear temporary previews after successful saving.
    editNewPreviewUrls.forEach((url) => URL.revokeObjectURL(url));
    editNewPreviewUrls = [];
    selectedEditImages = [];
    selectedMainEditImage = null;
    editImageOrder = [];
    imagesMarkedForRemoval.clear();

    editingProductId = null;
    editForm.reset();
    editSection.hidden = true;

    try {
      await loadAdminProducts();
    } catch (refreshError) {
      console.error("Inventory refresh failed:", refreshError);
    }

    if (cleanupFailures.length > 0) {
      alert(
        "Product saved successfully, but " +
          cleanupFailures.length +
          " removed image(s) could not be cleaned up from Storage. " +
          "Check the browser console.",
      );
    } else {
      alert("Product and image gallery saved successfully!");
    }
  } catch (error) {
    console.error("Error saving product:", error);

    // Only roll back new uploads if Firestore was not updated.
    if (!firestoreSaved) {
      for (const imageRef of uploadedRefs) {
        try {
          await deleteObject(imageRef);
        } catch (cleanupError) {
          console.error(
            "Failed to roll back uploaded image:",
            imageRef.fullPath,
            cleanupError,
          );
        }
      }
    }

    alert("Unable to save product: " + error.message);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = "Save Changes";
  }
});

const addProductForm = document.getElementById("add-product-form");
const addProductButton = document.getElementById("add-product-button");
const addProductMessage = document.getElementById("add-product-message");

addProductForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const name = document.getElementById("add-name").value.trim();
  const priceText = document.getElementById("add-price").value;
  const stockText = document.getElementById("add-stock").value;
  const category = document.getElementById("add-category").value.trim();
  const description = document.getElementById("add-description").value.trim();

  // Get all images selected by the admin
  const imageFiles = Array.from(document.getElementById("add-image").files);

  const price = Number(priceText);
  const stock = Number(stockText);

  if (
    !name ||
    !category ||
    imageFiles.length === 0 ||
    priceText === "" ||
    stockText === "" ||
    !Number.isFinite(price) ||
    price < 0 ||
    !Number.isSafeInteger(stock) ||
    stock < 0
  ) {
    addProductMessage.textContent = "Please enter valid product details.";
    return;
  }

  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

  const invalidImage = imageFiles.some(
    (file) => !allowedTypes.includes(file.type) || file.size >= 5 * 1024 * 1024,
  );

  if (invalidImage) {
    addProductMessage.textContent =
      "Each image must be JPG, PNG, or WebP and smaller than 5 MB.";
    return;
  }

  const productId = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  if (!productId) {
    addProductMessage.textContent = "Enter a valid product name.";
    return;
  }

  addProductButton.disabled = true;
  addProductButton.textContent = "Uploading...";
  addProductMessage.textContent = "Uploading product image...";

  try {
    const productRef = doc(db, "products", productId);

    // Check for an existing product before uploading
    const existingProduct = await getDoc(productRef);

    if (existingProduct.exists()) {
      throw new Error("A product with this name already exists.");
    }

    const imageUrls = [];

    // Upload each selected image to Firebase Storage
    for (const imageFile of imageFiles) {
      const extension =
        imageFile.type === "image/png"
          ? "png"
          : imageFile.type === "image/webp"
            ? "webp"
            : "jpg";

      const imageName = `${crypto.randomUUID()}.${extension}`;

      const imageRef = ref(storage, `products/${imageName}`);

      await uploadBytes(imageRef, imageFile, {
        contentType: imageFile.type,
      });

      const downloadUrl = await getDownloadURL(imageRef);

      imageUrls.push(downloadUrl);
    }

    // The first selected image becomes the main image
    const imageUrl = imageUrls[0];

    addProductButton.textContent = "Saving...";
    addProductMessage.textContent = "Saving product to Firestore...";

    // Create only if the document does not already exist
    await runTransaction(db, async (transaction) => {
      const currentProduct = await transaction.get(productRef);

      if (currentProduct.exists()) {
        throw new Error("A product with this name already exists.");
      }

      transaction.set(productRef, {
        id: productId,
        name,
        price,
        stock,
        collection: category,
        description,
        image: imageUrl,
        gallery: imageUrls,
        featured: false,
      });
    });

    addProductMessage.textContent = "Product added successfully!";
    addProductForm.reset();

    clearAddImagePreviews();
    selectedImages = [];

    await loadAdminProducts();
  } catch (error) {
    console.error("Error adding product:", error);
    addProductMessage.textContent = "Unable to add product: " + error.message;
  } finally {
    addProductButton.disabled = false;
    addProductButton.textContent = "Add Product";
  }
});

const imageInput = document.getElementById("add-image");
const imagesPreview = document.getElementById("add-images-preview");

let previewUrls = [];
let selectedImages = [];
let selectedAddMainImage = null;

function clearAddImagePreviews() {
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = [];
  imagesPreview.replaceChildren();
}

function syncSelectedImages() {
  const dataTransfer = new DataTransfer();

  selectedImages.forEach((file) => {
    dataTransfer.items.add(file);
  });

  imageInput.files = dataTransfer.files;
}

let draggedAddImage = null;

function enableAddImageDragging(wrapper, file) {
  wrapper.addEventListener("dragstart", (event) => {
    const fromIndex = selectedImages.indexOf(file);

    // Main Image cannot be dragged.
    if (fromIndex <= 0) {
      event.preventDefault();
      return;
    }

    draggedAddImage = file;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "add-image");
    wrapper.style.opacity = "0.5";
  });

  wrapper.addEventListener("dragover", (event) => {
    const targetIndex = selectedImages.indexOf(file);

    if (!draggedAddImage || targetIndex <= 0 || draggedAddImage === file) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    wrapper.style.outline = "2px dashed #166534";
  });

  wrapper.addEventListener("dragleave", () => {
    wrapper.style.outline = "none";
  });

  wrapper.addEventListener("drop", (event) => {
    event.preventDefault();
    wrapper.style.outline = "none";

    const fromIndex = selectedImages.indexOf(draggedAddImage);
    const toIndex = selectedImages.indexOf(file);

    // Keep Main Image locked at position 1.
    if (fromIndex <= 0 || toIndex <= 0 || fromIndex === toIndex) {
      return;
    }

    const [movedImage] = selectedImages.splice(fromIndex, 1);
    selectedImages.splice(toIndex, 0, movedImage);

    draggedAddImage = null;

    syncSelectedImages();
    renderSelectedImages();
  });

  wrapper.addEventListener("dragend", () => {
    wrapper.style.opacity = "1";
    wrapper.style.outline = "none";
    draggedAddImage = null;

    imagesPreview.querySelectorAll(".edit-image-card").forEach((card) => {
      card.style.outline = "none";
    });
  });
}

function renderSelectedImages() {
  // Clear old previews and release their temporary URLs
  clearAddImagePreviews();

  selectedImages.forEach((file, index) => {
    const url = URL.createObjectURL(file);
    previewUrls.push(url);

    const wrapper = document.createElement("div");
    wrapper.style.position = "relative";
    wrapper.style.width = "160px";
    wrapper.classList.add("edit-image-card");
    wrapper.style.cursor = "pointer";
    wrapper.style.borderRadius = "8px";

    wrapper.draggable = index !== 0;
    wrapper.style.cursor = wrapper.draggable ? "grab" : "default";

    enableAddImageDragging(wrapper, file);

    // Image preview
    const img = document.createElement("img");
    img.src = url;
    img.draggable = false;
    img.alt = `Product image ${index + 1}`;
    img.style.width = "160px";
    img.style.height = "160px";
    img.style.objectFit = "cover";
    img.style.borderRadius = "8px";

    // Image label
    const caption = document.createElement("p");
    caption.textContent =
      index === 0 ? "Main Image" : `Gallery Image ${index + 1}`;

    // Main Image selection button
    const mainButton = document.createElement("button");
    mainButton.type = "button";

    const isMain = index === 0;

    mainButton.textContent = isMain ? "★ Selected Main" : "☆ Set as Main";

    mainButton.style.background = isMain ? "#166534" : "#222";
    mainButton.style.color = "white";
    mainButton.style.padding = "8px 10px";
    mainButton.style.fontSize = "12px";
    mainButton.style.borderRadius = "6px";
    mainButton.style.marginTop = "5px";
    mainButton.disabled = isMain;

    mainButton.addEventListener("click", () => {
      selectedAddMainImage = file;

      // Move the selected image to position 1.
      selectedImages.splice(index, 1);
      selectedImages.unshift(file);

      syncSelectedImages();
      renderSelectedImages();
    });

    // Red remove button
    const removeButton = document.createElement("button");

    removeButton.type = "button";
    removeButton.textContent = "×";
    removeButton.title = "Remove image";

    removeButton.style.position = "absolute";
    removeButton.style.top = "6px";
    removeButton.style.right = "6px";
    removeButton.style.background = "#dc2626";
    removeButton.style.color = "#fff";
    removeButton.style.border = "none";
    removeButton.style.borderRadius = "50%";
    removeButton.style.width = "28px";
    removeButton.style.height = "28px";
    removeButton.style.padding = "0";
    removeButton.style.fontSize = "20px";
    removeButton.style.cursor = "pointer";

    removeButton.addEventListener("click", () => {
      // Remove only the clicked image
      selectedImages.splice(index, 1);

      // Update the file input
      syncSelectedImages();

      // Rebuild the previews and image numbering
      renderSelectedImages();
    });

    wrapper.appendChild(img);
    wrapper.appendChild(removeButton);
    wrapper.appendChild(caption);
    wrapper.appendChild(mainButton);

    imagesPreview.appendChild(wrapper);
  });

  // Show the selected Main Image in both cover previews
  const mainImageUrl = selectedImages.length > 0 ? previewUrls[0] : null;

  updateAddProductCoverPreviews(mainImageUrl);
}

// Handle new files selected by the admin
imageInput.addEventListener("change", () => {
  const newFiles = Array.from(imageInput.files);

  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

  const invalidFile = newFiles.some(
    (file) => !allowedTypes.includes(file.type) || file.size >= 5 * 1024 * 1024,
  );

  if (invalidFile) {
    alert("Each image must be JPG, PNG, or WebP and smaller than 5 MB.");
    syncSelectedImages();
    return;
  }

  // Avoid adding the same File object twice
  for (const file of newFiles) {
    if (!selectedImages.includes(file)) {
      selectedImages.push(file);
    }
  }

  syncSelectedImages();
  renderSelectedImages();
});
imageInput.addEventListener("click", () => {
  imageInput.value = "";
});

const editImageInput = document.getElementById("edit-image");
const editImagePreview = document.getElementById("edit-image-preview");

let editPreviewUrl = null;
let selectedEditImages = [];
let selectedMainEditImage = null;
let editNewPreviewUrls = [];

function renderNewEditImages() {
  const container = document.getElementById("edit-new-images-preview");

  // Remove previous previews and release temporary URLs
  editNewPreviewUrls.forEach((url) => URL.revokeObjectURL(url));
  editNewPreviewUrls = [];

  container.replaceChildren();

  selectedEditImages.forEach((file, index) => {
    const previewUrl = URL.createObjectURL(file);
    editNewPreviewUrls.push(previewUrl);

    const wrapper = document.createElement("div");
    wrapper.style.position = "relative";
    wrapper.style.width = "160px";
    wrapper.classList.add("edit-image-card");
    const imageKey = file.name + "_" + file.size + "_" + file.lastModified;
    wrapper.dataset.imageKey = imageKey;
    enableEditImageDragging(wrapper);
    wrapper.style.cursor = "pointer";
    wrapper.style.borderRadius = "8px";

    const img = document.createElement("img");
    img.src = previewUrl;
    img.alt = file.name;
    img.style.width = "160px";
    img.style.height = "160px";
    img.style.objectFit = "cover";
    img.style.borderRadius = "8px";

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "×";
    removeButton.title = "Remove selected image";

    removeButton.style.position = "absolute";
    removeButton.style.top = "6px";
    removeButton.style.right = "6px";
    removeButton.style.background = "#dc2626";
    removeButton.style.color = "white";
    removeButton.style.borderRadius = "50%";
    removeButton.style.width = "28px";
    removeButton.style.height = "28px";
    removeButton.style.padding = "0";

    removeButton.addEventListener("click", () => {
      if (selectedMainEditImage === file) {
        selectedMainEditImage = null;
      }

      selectedEditImages.splice(index, 1);

      editImageOrder = editImageOrder.filter((key) => key !== imageKey);

      renderNewEditImages();
    });

    const caption = document.createElement("p");
    caption.classList.add("edit-image-caption");
    caption.textContent = `New Image ${index + 1}`;

    const mainButton = document.createElement("button");

    mainButton.type = "button";

    const isSelectedMain = selectedMainEditImage === file;

    mainButton.textContent = isSelectedMain
      ? "★ Selected Main"
      : "☆ Set as Main";

    mainButton.style.background = isSelectedMain ? "#166534" : "#222";
    mainButton.style.color = "white";
    mainButton.style.padding = "8px 10px";
    mainButton.style.fontSize = "12px";
    mainButton.style.borderRadius = "6px";
    mainButton.style.marginTop = "5px";

    mainButton.dataset.newMainIndex = String(index);

    mainButton.addEventListener("click", () => {
      selectedMainEditImage = file;

      refreshEditMainButtons();
    });

    wrapper.appendChild(img);
    wrapper.appendChild(removeButton);
    wrapper.appendChild(caption);
    wrapper.appendChild(mainButton);

    container.appendChild(wrapper);
  });

  document.getElementById("new-edit-image-label").hidden =
    selectedEditImages.length === 0;
  refreshEditMainButtons();
  refreshEditImageOrder();
}

editImageInput.addEventListener("change", () => {
  const newImageLabel = document.getElementById("new-edit-image-label");

  const newFiles = Array.from(editImageInput.files);

  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

  const invalidFile = newFiles.some(
    (file) => !allowedTypes.includes(file.type) || file.size >= 5 * 1024 * 1024,
  );

  if (invalidFile) {
    alert("Each image must be JPG, PNG, or WebP and smaller than 5 MB.");
    editImageInput.value = "";
    return;
  }

  for (const file of newFiles) {
    const alreadySelected = selectedEditImages.some(
      (existing) =>
        existing.name === file.name &&
        existing.size === file.size &&
        existing.lastModified === file.lastModified,
    );

    if (!alreadySelected) {
      selectedEditImages.push(file);
      editImageOrder.push(
        file.name + "_" + file.size + "_" + file.lastModified,
      );
    }
  }
  renderNewEditImages();

  // Clear previous temporary preview
  if (editPreviewUrl) {
    URL.revokeObjectURL(editPreviewUrl);
    editPreviewUrl = null;
  }

  const file = editImageInput.files[0];

  // No image selected
  if (!file) {
    editImagePreview.hidden = true;
    editImagePreview.removeAttribute("src");
    newImageLabel.hidden = true;
    return;
  }

  // Validate image
  if (!allowedTypes.includes(file.type) || file.size >= 5 * 1024 * 1024) {
    alert("Choose a JPG, PNG, or WebP image smaller than 5 MB.");

    editImageInput.value = "";
    editImagePreview.hidden = true;
    editImagePreview.removeAttribute("src");
    newImageLabel.hidden = true;
    return;
  }

  // Display newly selected image
  editPreviewUrl = URL.createObjectURL(file);

  // Multiple-image previews are handled by renderNewEditImages().
  editImagePreview.hidden = true;
});

function isFirebaseStorageImage(imageUrl) {
  if (typeof imageUrl !== "string") {
    return false;
  }

  try {
    const url = new URL(imageUrl);

    return (
      url.protocol === "https:" &&
      url.hostname === "firebasestorage.googleapis.com" &&
      url.pathname.startsWith("/v0/b/dazzle-crystals.firebasestorage.app/o/")
    );
  } catch (error) {
    return false;
  }
}

async function deleteUnusedProductImage(imageUrl) {
  // Never delete local images or unrelated URLs
  if (!isFirebaseStorageImage(imageUrl)) {
    return;
  }

  // Check whether any product still references this image
  const snapshot = await getDocs(collection(db, "products"));

  let isStillUsed = false;

  snapshot.forEach((productDoc) => {
    const product = productDoc.data();

    const imageUrls = [
      product.image,
      ...(Array.isArray(product.gallery) ? product.gallery : []),
    ];

    if (imageUrls.includes(imageUrl)) {
      isStillUsed = true;
    }
  });

  if (isStillUsed) {
    console.log("Image is still used by a product. Skipping deletion.");
    return;
  }

  // Delete the unused image from Firebase Storage
  await deleteObject(ref(storage, imageUrl));

  console.log("Unused product image deleted from Storage:", imageUrl);
}

// Load customer orders for the Admin Dashboard
async function loadAdminOrders() {
  const ordersMessage = document.getElementById("admin-orders-message");
  const ordersTable = document.getElementById("admin-orders-table");
  const ordersList = document.getElementById("admin-orders-list");

  ordersMessage.textContent = "Loading customer orders...";
  ordersTable.hidden = true;
  ordersList.replaceChildren();

  try {
    const ordersSnapshot = await getDocs(collectionGroup(db, "orders"));

    console.log("Customer orders found:", ordersSnapshot.size);

    // Display customer orders in the table
    ordersSnapshot.forEach((orderDoc) => {
      const order = orderDoc.data();

      // Support Stripe orders and legacy customer records.
      const customer = order.shipping || order.customer || {};

      const row = document.createElement("tr");

      const values = [
        order.orderId ?? orderDoc.id,
        customer.name || "N/A",
        order.date ?? "N/A",
        `$${Number(order.total ?? 0).toFixed(2)}`,
        order.status ?? "Processing",
      ];

      values.forEach((value) => {
        const cell = document.createElement("td");
        cell.textContent = String(value);
        row.appendChild(cell);
      });

      // Order status dropdown
      const actionsCell = document.createElement("td");

      const statusSelect = document.createElement("select");

      // Define allowed fulfillment transitions for paid orders.
      const allowedTransitions = {
        Confirmed: ["Processing", "Shipped"],
        Processing: ["Shipped"],
        Shipped: ["Delivered"],
        Delivered: [],
      };

      const currentStatus = order.status || "Unknown";
      const isPaid = order.paymentStatus === "paid";

      // Unpaid and unverified orders remain read-only.
      const nextStatuses = isPaid
        ? allowedTransitions[currentStatus] || []
        : [];

      // Always display the actual current order status.
      const statuses = [currentStatus, ...nextStatuses];

      statuses.forEach((status) => {
        const option = document.createElement("option");
        option.value = status;
        option.textContent = status;
        statusSelect.appendChild(option);
      });

      // Display the current order status.
      statusSelect.value = currentStatus;

      // Disable fulfillment changes when no transitions are allowed.
      statusSelect.disabled = nextStatuses.length === 0;

      statusSelect.style.padding = "8px";
      statusSelect.style.borderRadius = "6px";
      statusSelect.style.border = "1px solid #ddd";

      // Save the selected order status to Firestore
      statusSelect.addEventListener("change", async () => {
        const previousStatus = order.status || "Unknown";
        const newStatus = statusSelect.value;

        if (newStatus === previousStatus) return;

        // Validate payment and the requested fulfillment transition.
        const validTransitions = allowedTransitions[previousStatus] || [];

        if (
          order.paymentStatus !== "paid" ||
          !validTransitions.includes(newStatus)
        ) {
          statusSelect.value = previousStatus;
          alert("This order status transition is not allowed.");
          return;
        }

        statusSelect.disabled = true;

        try {
          // Update fulfillment status without changing payment data.
          await updateDoc(orderDoc.ref, {
            status: newStatus,
          });

          order.status = newStatus;

          // Refresh the table and available status transitions.
          await loadAdminOrders();

          console.log("Order status updated:", order.orderId, newStatus);
        } catch (error) {
          console.error("Unable to update order status:", error);

          statusSelect.value = previousStatus;
          statusSelect.disabled = false;

          alert("Unable to update order status. Please try again.");
        }
      });

      actionsCell.appendChild(statusSelect);

      // View Details button
      const viewDetailsButton = document.createElement("button");

      viewDetailsButton.type = "button";
      viewDetailsButton.textContent = "View Details";

      viewDetailsButton.style.background = "#222";
      viewDetailsButton.style.color = "white";
      viewDetailsButton.style.marginLeft = "10px";
      viewDetailsButton.style.padding = "8px 12px";

      viewDetailsButton.addEventListener("click", () => {
        const detailsPanel = document.getElementById("admin-order-details");
        const detailsContent = document.getElementById(
          "admin-order-details-content",
        );

        // Clear previously displayed order details
        detailsContent.replaceChildren();

        // Create order information
        const orderInfo = document.createElement("div");

        const details = [
          ["Order ID", order.orderId ?? orderDoc.id],
          ["Customer", customer.name || "N/A"],
          ["Email", customer.email || "N/A"],
          ["Phone", customer.phone || "N/A"],
          [
            "Address",
            [
              customer.street || customer.address,
              customer.city,
              customer.state,
              customer.zip,
            ]
              .filter(Boolean)
              .join(", "),
          ],
          ["Payment Status", order.paymentStatus ?? "Unverified"],
          ["Date", order.date ?? "N/A"],
          ["Status", order.status ?? "Processing"],
          ["Subtotal", `$${Number(order.subtotal ?? 0).toFixed(2)}`],
          ["Delivery", `$${Number(order.delivery ?? 0).toFixed(2)}`],
          ["Total", `$${Number(order.total ?? 0).toFixed(2)}`],
        ];

        details.forEach(([label, value]) => {
          const paragraph = document.createElement("p");

          const strong = document.createElement("strong");
          strong.textContent = `${label}: `;

          paragraph.appendChild(strong);
          paragraph.appendChild(document.createTextNode(value || "N/A"));

          orderInfo.appendChild(paragraph);
        });

        detailsContent.appendChild(orderInfo);

        // Display purchased products
        const productsHeading = document.createElement("h4");
        productsHeading.textContent = "Purchased Products";
        detailsContent.appendChild(productsHeading);

        (Array.isArray(order.items) ? order.items : []).forEach((item) => {
          const product = document.createElement("p");

          product.textContent = `${item.name ?? "Product"} — $${Number(item.price ?? 0).toFixed(2)} × ${item.quantity ?? 1}`;

          detailsContent.appendChild(product);
        });

        detailsPanel.hidden = false;
        detailsPanel.scrollIntoView({ behavior: "smooth" });
      });

      actionsCell.appendChild(viewDetailsButton);
      row.appendChild(actionsCell);

      ordersList.appendChild(row);
    });

    // Show the table when orders exist
    ordersTable.hidden = ordersSnapshot.empty;

    ordersMessage.textContent = ordersSnapshot.empty
      ? "No customer orders found."
      : `Found ${ordersSnapshot.size} customer order(s).`;
  } catch (error) {
    console.error("Error loading customer orders:", error);
    ordersMessage.textContent = "Unable to load customer orders.";
  }
}

// Close the Customer Order Details panel
const closeOrderDetailsButton = document.getElementById("close-order-details");

closeOrderDetailsButton.addEventListener("click", () => {
  const detailsPanel = document.getElementById("admin-order-details");

  detailsPanel.hidden = true;
});

// Admin Dashboard navigation
const inventorySection = document
  .querySelector("#products-table")
  .closest("section");
const addProductSection = document.getElementById("add-product-section");
const ordersSection = document.getElementById("admin-orders-section");

const inventoryNav = document.getElementById("nav-inventory");
const addProductNav = document.getElementById("nav-add-product");
const ordersNav = document.getElementById("nav-orders");

function showAdminSection(sectionName) {
  // Hide all main sections
  inventorySection.hidden = true;
  addProductSection.hidden = true;
  ordersSection.hidden = true;

  // Hide edit form and order details
  editSection.hidden = true;
  document.getElementById("admin-order-details").hidden = true;

  // Show the selected section
  if (sectionName === "inventory") {
    inventorySection.hidden = false;
  } else if (sectionName === "add-product") {
    addProductSection.hidden = false;
  } else if (sectionName === "orders") {
    ordersSection.hidden = false;
  }
}

// Navigation button events
inventoryNav.addEventListener("click", () => {
  showAdminSection("inventory");
});

addProductNav.addEventListener("click", () => {
  showAdminSection("add-product");
});

ordersNav.addEventListener("click", () => {
  showAdminSection("orders");
});

// Default view
showAdminSection("inventory");
