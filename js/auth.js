import { auth, db } from "./firebase.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-auth.js";

import {
  doc,
  setDoc,
  getDoc,
} from "https://www.gstatic.com/firebasejs/11.9.1/firebase-firestore.js";

// =========================
// AUTH MODAL OPEN/CLOSE
// =========================

const signinBtn = document.getElementById("signin-btn");

const authOverlay = document.getElementById("auth-overlay");

const authClose = document.getElementById("auth-close");

// OPEN AUTH MODAL
// ONLY IF USER NOT LOGGED IN

signinBtn.addEventListener("click", () => {
  const currentUser = JSON.parse(localStorage.getItem("currentUser"));

  // USER LOGGED IN

  if (currentUser) {
    accountDropdown.classList.toggle("show-dropdown");
  }

  // USER NOT LOGGED IN
  else {
    authOverlay.classList.add("show-auth");
  }
});

// CLOSE MODAL

authClose.addEventListener("click", () => {
  authOverlay.classList.remove("show-auth");
});

// CLOSE ON OUTSIDE CLICK

authOverlay.addEventListener("click", (e) => {
  if (e.target === authOverlay) {
    authOverlay.classList.remove("show-auth");
  }
});

// =========================
// AUTH TAB SWITCHING
// =========================

const signinTab = document.getElementById("signin-tab");

const signupTab = document.getElementById("signup-tab");

const signinForm = document.getElementById("signin-form");

const signupForm = document.getElementById("signup-form");

// SHOW SIGN IN

signinTab.addEventListener("click", () => {
  signinTab.classList.add("active-tab");

  signupTab.classList.remove("active-tab");

  signinForm.classList.remove("hidden-form");

  signupForm.classList.add("hidden-form");
});

// SHOW SIGN UP

signupTab.addEventListener("click", () => {
  signupTab.classList.add("active-tab");

  signinTab.classList.remove("active-tab");

  signupForm.classList.remove("hidden-form");

  signinForm.classList.add("hidden-form");
});

// =========================
// SIGN UP FUNCTIONALITY
// =========================

const signupFormElement = document.getElementById("signup-form");

signupFormElement.addEventListener("submit", async (e) => {
  e.preventDefault();

  const firstName = document.getElementById("signup-firstname").value;

  const lastName = document.getElementById("signup-lastname").value;

  const email = document.getElementById("signup-email").value;

  const password = document.getElementById("signup-password").value;

  const confirmPassword = document.getElementById(
    "signup-confirm-password",
  ).value;

  if (password !== confirmPassword) {
    alert("Passwords do not match");
    return;
  }

  try {
    const userCredential = await createUserWithEmailAndPassword(
      auth,
      email,
      password,
    );

    const firebaseUser = userCredential.user;

    await setDoc(doc(db, "users", firebaseUser.uid), {
      firstName,
      lastName,
      email,
      createdAt: new Date().toISOString(),
    });

    alert("Account created successfully");

    signupFormElement.reset();

    signinTab.click();
  } catch (error) {
    alert(error.message);
  }
});

// =========================
// SIGN IN FUNCTIONALITY
// =========================

const signinFormElement = document.getElementById("signin-form");

signinFormElement.addEventListener("submit", async (e) => {
  e.preventDefault();

  const email = document.getElementById("signin-email").value;

  const password = document.getElementById("signin-password").value;

  try {
    const userCredential = await signInWithEmailAndPassword(
      auth,
      email,
      password,
    );

    const firebaseUser = userCredential.user;

    const currentUser = {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
    };

    localStorage.setItem("currentUser", JSON.stringify(currentUser));

    alert("Welcome back!");

    signinFormElement.reset();

    authOverlay.classList.remove("show-auth");

    location.reload();
  } catch (error) {
    alert("Invalid email or password");
  }
});

const signinButton = document.getElementById("signin-btn");
const signinText = document.getElementById("signin-text");

// Listen for Firebase Authentication state changes
onAuthStateChanged(auth, async (firebaseUser) => {
  if (firebaseUser) {
    try {
      const userRef = doc(db, "users", firebaseUser.uid);
      const docSnap = await getDoc(userRef);

      if (auth.currentUser?.uid !== firebaseUser.uid) return;

      if (docSnap.exists()) {
        const userData = docSnap.data();

        const firstName = userData.firstName || "";
        const lastName = userData.lastName || "";

        const initials = (
          firstName.charAt(0) + lastName.charAt(0)
        ).toUpperCase();

        signinText.textContent = initials || "Account";
      } else {
        signinText.textContent = "Account";
      }

      signinButton.classList.add("logged-in");

      localStorage.setItem(
        "currentUser",
        JSON.stringify({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          ...(docSnap.exists() ? docSnap.data() : {}),
        }),
      );
    } catch (error) {
      console.error("Unable to load user profile:", error);

      // User is still authenticated even if profile loading fails
      if (auth.currentUser?.uid !== firebaseUser.uid) return;

      signinText.textContent = "Account";
      signinButton.classList.add("logged-in");
    }
  } else {
    signinText.textContent = "Sign In";
    signinButton.classList.remove("logged-in");
    localStorage.removeItem("currentUser");
  }
});

// =========================
// ACCOUNT DROPDOWN
// =========================

const accountDropdown = document.getElementById("account-dropdown");

// CLOSE DROPDOWN ON OUTSIDE CLICK

document.addEventListener("click", (e) => {
  if (!signinButton.contains(e.target) && !accountDropdown.contains(e.target)) {
    accountDropdown.classList.remove("show-dropdown");
  }
});

// =========================
// LOGOUT
// =========================

const logoutBtn = document.getElementById("logout-btn");

logoutBtn.addEventListener("click", async () => {
  try {
    // Sign out from Firebase Authentication
    await signOut(auth);

    // Remove locally stored user information
    localStorage.removeItem("currentUser");

    // Refresh the website
    location.reload();
  } catch (error) {
    console.error("Logout failed:", error);
    alert("Unable to sign out. Please try again.");
  }
});
