import { loadProducts } from "./products-firestore.js";
import { loadCart, addToCart, removeFromCart } from "./cart-firestore.js";
import {
  loadWishlist,
  addToWishlist,
  removeFromWishlist,
} from "./wishlist-firestore.js";

document.addEventListener("DOMContentLoaded", function () {
  // ================= MOBILE MENU =================

  const menuToggle = document.getElementById("menu-toggle");
  const nav = document.querySelector("nav");

  const mobileSearchToggle = document.getElementById("mobile-search-toggle");

  const mobileSearchPanel = document.getElementById("mobile-search-panel");

  if (mobileSearchToggle && mobileSearchPanel) {
    mobileSearchToggle.addEventListener("click", () => {
      mobileSearchPanel.classList.toggle("active");

      if (mobileSearchPanel.classList.contains("active")) {
        mobileSearchInput.focus();
      }
    });
  }

  const mobileSearchInput = document.getElementById("mobile-search-input");

  if (mobileSearchInput) {
    mobileSearchInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        const searchTerm = mobileSearchInput.value.trim();

        if (searchTerm !== "") {
          window.location.href = `shop.html?search=${encodeURIComponent(searchTerm)}`;
        }
      }
    });
  }

  if (menuToggle) {
    menuToggle.addEventListener("click", () => {
      nav.classList.toggle("active");
    });
  }

  // =========================
  // CURRENT USER CART KEY
  // =========================

  const currentUser = JSON.parse(localStorage.getItem("currentUser"));

  let cart = [];
  let wishlist = [];

  const cartKey = currentUser ? `cart_${currentUser.email}` : "cart_guest";
  function isItemInCart(id) {
    return cart.some((item) => item.id === id);
  }

  const cartDisplay = document.getElementById("cart-count");
  const mobileCartDisplay = document.getElementById("mobile-cart-count");
  const searchInput = document.getElementById("search-input");

  if (searchInput) {
    searchInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        const searchTerm = searchInput.value.trim();

        if (searchTerm !== "") {
          window.location.href = `shop.html?search=${encodeURIComponent(searchTerm)}`;
        }
      }
    });
  }
  const resultCount = document.getElementById("result-count");
  const priceCheckboxes = document.querySelectorAll(".price-filter");
  const noResults = document.getElementById("no-results");

  // GET COLLECTION FROM URL
  const params = new URLSearchParams(window.location.search);
  const selectedCollection = params.get("collection");
  const searchTerm = params.get("search");

  // Update count
  function updateCartCount() {
    if (cartDisplay) {
      cartDisplay.textContent = cart.length;
    }

    if (mobileCartDisplay) {
      mobileCartDisplay.textContent = cart.length;
    }
  }

  // Load public products independently of customer data
  if (currentUser?.uid) {
    Promise.allSettled([
      loadCart(currentUser.uid),
      loadWishlist(currentUser.uid),
    ]).then(([cartResult, wishlistResult]) => {
      if (cartResult.status === "fulfilled") {
        cart = cartResult.value;
      } else {
        console.error("Unable to load cart:", cartResult.reason);
      }

      if (wishlistResult.status === "fulfilled") {
        wishlist = wishlistResult.value;
      } else {
        console.error("Unable to load wishlist:", wishlistResult.reason);
      }

      updateCartCount();
      startProducts();
    });
  } else {
    cart = JSON.parse(localStorage.getItem(cartKey)) || [];
    updateCartCount();
    startProducts();
  }

  // COLLECTION FILTER LOGIC

  const checkboxes = document.querySelectorAll(".collection-filter");

  checkboxes.forEach((cb) => {
    cb.addEventListener("change", filterProducts);
  });

  priceCheckboxes.forEach((cb) => {
    cb.addEventListener("change", filterProducts);
  });

  const clearBtn = document.getElementById("clear-filters");

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      checkboxes.forEach((cb) => (cb.checked = false));
      priceCheckboxes.forEach((cb) => (cb.checked = false));

      filterProducts();

      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  function filterProducts() {
    let selectedCollections = [];
    let selectedPrices = [];
    let visibleCount = 0;

    checkboxes.forEach((cb) => {
      if (cb.checked) {
        selectedCollections.push(cb.value);
      }
    });

    priceCheckboxes.forEach((cb) => {
      if (cb.checked) {
        selectedPrices.push(cb.value);
      }
    });

    const products = document.querySelectorAll(".product-card");
    products.forEach((product) => {
      const category = product.getAttribute("data-collection");
      const price = Number(
        product.querySelector(".price").textContent.replace("$", ""),
      );

      let matchCollection = false;
      let matchPrice = false;

      if (selectedCollections.length > 0) {
        matchCollection = selectedCollections.includes(category);
      }

      if (selectedPrices.length > 0) {
        selectedPrices.forEach((range) => {
          const [min, max] = range.split("-").map(Number);

          if (price >= min && price <= max) {
            matchPrice = true;
          }
        });
      }

      let show = true;

      if (selectedCollections.length > 0) {
        show = show && matchCollection;
      }

      if (selectedPrices.length > 0) {
        show = show && matchPrice;
      }

      if (selectedCollections.length === 0 && selectedPrices.length === 0) {
        product.style.display = "block";
        visibleCount++;
      } else if (show) {
        product.style.display = "block";
        visibleCount++;
      } else {
        product.style.display = "none";
      }
    });

    if (resultCount) {
      resultCount.textContent = visibleCount + " Results";
    }

    if (noResults) {
      if (visibleCount === 0) {
        noResults.textContent = "No crystals match your filters ✨";
        noResults.style.display = "block";
      } else {
        noResults.style.display = "none";
      }
    }
  }

  const desktopSort = document.getElementById("sort");
  const mobileSort = document.getElementById("mobile-sort");

  if (desktopSort) {
    desktopSort.addEventListener("change", sortProducts);
  }

  if (mobileSort) {
    mobileSort.addEventListener("change", sortProducts);
  }

  function sortProducts(event) {
    const value = event.target.value;
    const grid = document.querySelector(".product-grid");
    const items = Array.from(document.querySelectorAll(".product-card"));

    let sortedItems;

    if (value === "low-high") {
      sortedItems = items.sort((a, b) => {
        return (
          a.querySelector(".price").textContent.replace("$", "") -
          b.querySelector(".price").textContent.replace("$", "")
        );
      });
    } else if (value === "high-low") {
      sortedItems = items.sort((a, b) => {
        return (
          b.querySelector(".price").textContent.replace("$", "") -
          a.querySelector(".price").textContent.replace("$", "")
        );
      });
    } else {
      return;
    }

    grid.innerHTML = "";
    sortedItems.forEach((item) => grid.appendChild(item));
  }

  // LOAD PRODUCTS
  function startProducts() {
    loadProducts()
      .then((products) => {
        let currentPage = 0;
        const itemsPerPage = window.innerWidth <= 600 ? 1 : 4;
        let totalPages = 0;

        const isHomePage =
          window.location.pathname.includes("index.html") ||
          window.location.pathname === "/" ||
          window.location.pathname.endsWith("/dazzle-crystals/") || // ✅ your repo name
          window.location.pathname.endsWith("/"); // ✅ any subfolder root

        const container = document.getElementById("product-container");
        const nextBtn = document.getElementById("next-btn");
        const prevBtn = document.getElementById("prev-btn");

        if (!container) return;

        function renderProducts(products) {
          const featuredProducts = products.filter((p) => p.featured);
          totalPages = Math.ceil(featuredProducts.length / itemsPerPage);

          const start = currentPage * itemsPerPage;
          const end = start + itemsPerPage;

          const visibleProducts = featuredProducts.slice(start, end); // ✅ FIXED

          container.innerHTML = "";

          visibleProducts.forEach((product) => {
            const card = document.createElement("div");
            card.classList.add("product-card");
            card.setAttribute("data-collection", product.collection);

            card.innerHTML = `
    <div class="wishlist-icon">
        <i class="fa-regular fa-heart"></i>
    </div>

    ${
      product.image
        ? `
        <a href="product.html?id=${product.id}">
            <img src="${product.image}" alt="${product.name}">
        </a>
        `
        : `<div class="no-image">No Image</div>`
    }

    <a href="product.html?id=${product.id}" class="product-link">
        <h3>${product.name}</h3>
    </a>

    <p class="price">$${product.price}</p>

    <button 
        data-name="${product.name}"
        data-price="${product.price}"
        data-image="${product.image}"
        data-link="#"
    >
        Add to Cart
    </button>
`;

            container.appendChild(card);
            const wishlistIcon = card.querySelector(".wishlist-icon i");

            const currentUser = JSON.parse(localStorage.getItem("currentUser"));

            const alreadyWishlisted = wishlist.some(
              (item) => item.id === product.id,
            );

            if (alreadyWishlisted) {
              wishlistIcon.classList.remove("fa-regular");
              wishlistIcon.classList.add("fa-solid");
            }

            wishlistIcon.addEventListener("click", () => {
              const exists = wishlist.some((item) => item.id === product.id);

              if (exists) {
                wishlist = wishlist.filter((item) => item.id !== product.id);

                if (currentUser?.uid) {
                  removeFromWishlist(currentUser.uid, product.id);
                }

                wishlistIcon.classList.remove("fa-solid");
                wishlistIcon.classList.add("fa-regular");
              } else {
                const wishlistItem = {
                  id: product.id,
                  name: product.name,
                  price: product.price,
                  image: product.image,
                };

                wishlist.push(wishlistItem);

                wishlistIcon.classList.remove("fa-regular");
                wishlistIcon.classList.add("fa-solid");

                if (currentUser?.uid) {
                  addToWishlist(currentUser.uid, wishlistItem);
                }
              }
            });

            const button = card.querySelector("button");
            if (isItemInCart(product.id)) {
              button.textContent = "✔ Added";
            }

            button.addEventListener("click", () => {
              // 🔴 If already in cart
              if (isItemInCart(product.id)) {
                cart = cart.filter((item) => item.id !== product.id);

                localStorage.setItem(cartKey, JSON.stringify(cart));
                if (currentUser?.uid) {
                  removeFromCart(currentUser.uid, product.id);
                }
                updateCartCount();

                button.textContent = "Add To Cart";

                return;
              }

              // 🟢 Add new item
              const item = {
                id: product.id,
                name: product.name,
                price: product.price,
                image: product.image,
                link: "#",
              };

              cart.push(item);
              localStorage.setItem(cartKey, JSON.stringify(cart));
              if (currentUser?.uid) {
                addToCart(currentUser.uid, item);
              }
              updateCartCount();

              // ✅ Update button
              button.textContent = "✔ Added";

              // ✅ Show message
              const message = document.getElementById("cart-message");

              if (message) {
                message.textContent = item.name + " added to cart 🛒";
                message.classList.add("show");

                setTimeout(() => {
                  message.classList.remove("show");
                }, 2000);
              }
            });
          });

          // Disable buttons
          if (prevBtn && nextBtn) {
            prevBtn.disabled = currentPage === 0;
            nextBtn.disabled = currentPage === totalPages - 1;
          }
        }

        if (isHomePage) {
          renderProducts(products);
        } else {
          let currentShopPage = 1;

          const productsPerPage = 8;

          function renderShopProducts() {
            container.innerHTML = "";

            let filteredProducts = products;

            if (searchTerm) {
              filteredProducts = products.filter((product) => {
                return (
                  product.name
                    .toLowerCase()
                    .includes(searchTerm.toLowerCase()) ||
                  product.collection
                    .toLowerCase()
                    .includes(searchTerm.toLowerCase()) ||
                  product.description
                    .toLowerCase()
                    .includes(searchTerm.toLowerCase())
                );
              });
            }

            const start = (currentShopPage - 1) * productsPerPage;
            const end = start + productsPerPage;

            const paginatedProducts = filteredProducts.slice(start, end);

            paginatedProducts.forEach((product) => {
              const card = document.createElement("div");

              card.classList.add("product-card");

              card.setAttribute("data-collection", product.collection);

              card.innerHTML = `
    <div class="wishlist-icon">
        <i class="fa-regular fa-heart"></i>
    </div>

    <a href="product.html?id=${product.id}">
        <img src="${product.image}" alt="${product.name}">
    </a>

    <a href="product.html?id=${product.id}" class="product-link">
        <h3>${product.name}</h3>
    </a>

    <p class="price">$${product.price}</p>

    <button 
        data-name="${product.name}"
        data-price="${product.price}"
        data-image="${product.image}"
        data-link="#"
    >
        Add to Cart
    </button>
`;

              container.appendChild(card);
              const wishlistIcon = card.querySelector(".wishlist-icon i");

              const currentUser = JSON.parse(
                localStorage.getItem("currentUser"),
              );

              const alreadyWishlisted = wishlist.some(
                (item) => item.id === product.id,
              );

              if (alreadyWishlisted) {
                wishlistIcon.classList.remove("fa-regular");
                wishlistIcon.classList.add("fa-solid");
              }

              wishlistIcon.addEventListener("click", () => {
                const exists = wishlist.some((item) => item.id === product.id);

                if (exists) {
                  wishlist = wishlist.filter((item) => item.id !== product.id);

                  if (currentUser?.uid) {
                    removeFromWishlist(currentUser.uid, product.id);
                  }

                  wishlistIcon.classList.remove("fa-solid");
                  wishlistIcon.classList.add("fa-regular");
                } else {
                  const wishlistItem = {
                    id: product.id,
                    name: product.name,
                    price: product.price,
                    image: product.image,
                  };

                  wishlist.push(wishlistItem);

                  wishlistIcon.classList.remove("fa-regular");
                  wishlistIcon.classList.add("fa-solid");

                  if (currentUser?.uid) {
                    addToWishlist(currentUser.uid, wishlistItem);
                  }
                }
              });

              const button = card.querySelector("button");

              if (isItemInCart(product.id)) {
                button.textContent = "✔ Added";
              }

              button.addEventListener("click", () => {
                if (isItemInCart(product.id)) {
                  cart = cart.filter((item) => item.id !== product.id);

                  localStorage.setItem(cartKey, JSON.stringify(cart));
                  if (currentUser?.uid) {
                    removeFromCart(currentUser.uid, product.id);
                  }
                  updateCartCount();

                  button.textContent = "Add To Cart";

                  return;
                }

                const item = {
                  id: product.id,

                  name: product.name,

                  price: product.price,

                  image: product.image,

                  link: "#",
                };

                cart.push(item);

                localStorage.setItem(cartKey, JSON.stringify(cart));
                if (currentUser?.uid) {
                  addToCart(currentUser.uid, item);
                }

                updateCartCount();

                button.textContent = "✔ Added";

                const message = document.getElementById("cart-message");

                if (message) {
                  message.textContent = item.name + " added to cart 🛒";

                  message.classList.add("show");

                  setTimeout(() => {
                    message.classList.remove("show");
                  }, 2000);
                }
              });
            });

            renderPagination(filteredProducts.length);
          }

          function renderPagination(totalProducts) {
            let pagination = document.getElementById("pagination");

            if (!pagination) {
              pagination = document.createElement("div");

              pagination.id = "pagination";

              pagination.classList.add("pagination");

              container.parentElement.appendChild(pagination);
            }

            pagination.innerHTML = "";

            const totalPages = Math.ceil(totalProducts / productsPerPage);

            for (let i = 1; i <= totalPages; i++) {
              const btn = document.createElement("button");

              btn.textContent = i;

              if (i === currentShopPage) {
                btn.classList.add("active-page");
              }

              btn.addEventListener("click", () => {
                currentShopPage = i;

                renderShopProducts();

                window.scrollTo({
                  top: 0,

                  behavior: "smooth",
                });
              });

              pagination.appendChild(btn);
            }
          }

          renderShopProducts();
        }

        // Apply collection filter from URL AFTER rendering
        if (selectedCollection) {
          const checkbox = document.querySelector(
            `.collection-filter[value="${selectedCollection}"]`,
          );

          if (checkbox) {
            checkbox.checked = true;
            filterProducts();
          }
        }

        if (nextBtn && prevBtn) {
          nextBtn.addEventListener("click", () => {
            if (currentPage < totalPages - 1) {
              currentPage++;
              renderProducts(products);
            }
          });

          prevBtn.addEventListener("click", () => {
            if (currentPage > 0) {
              currentPage--;
              renderProducts(products);
            }
          });
        }
      })
      .catch((error) => console.log("Error loading products:", error));
  }
});

// =========================
// MOBILE FILTER MODAL
// =========================

const openFiltersBtn = document.getElementById("open-filters");
const closeFiltersBtn = document.getElementById("close-filters");
const filterOverlay = document.getElementById("filter-overlay");

if (openFiltersBtn && closeFiltersBtn && filterOverlay) {
  openFiltersBtn.addEventListener("click", () => {
    filterOverlay.classList.add("active");
    document.body.style.overflow = "hidden";
  });

  closeFiltersBtn.addEventListener("click", () => {
    filterOverlay.classList.remove("active");
    document.body.style.overflow = "auto";
  });

  filterOverlay.addEventListener("click", (e) => {
    if (e.target === filterOverlay) {
      filterOverlay.classList.remove("active");
      document.body.style.overflow = "auto";
    }
  });
}

const mobileClearBtn = document.getElementById("mobile-clear-filters");
const applyFiltersBtn = document.getElementById("apply-filters");

if (mobileClearBtn) {
  mobileClearBtn.addEventListener("click", () => {
    document.querySelectorAll(".price-filter").forEach((input) => {
      input.checked = false;
    });

    document.querySelectorAll(".collection-filter").forEach((input) => {
      input.checked = false;
    });
  });
}

if (applyFiltersBtn) {
  applyFiltersBtn.addEventListener("click", () => {
    filterOverlay.classList.remove("active");

    document.body.style.overflow = "auto";
  });
}
