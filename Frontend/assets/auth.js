"use strict";

const form = document.querySelector("#login-form, #signup-form");
const message = document.getElementById("auth-message");

function showAuthMessage(text) {
  message.textContent = text;
  message.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  const submitButton = form.querySelector('button[type="submit"]');
  const originalText = submitButton.textContent;
  const formData = new FormData(form);
  const payload = Object.fromEntries(formData.entries());
  submitButton.disabled = true;
  submitButton.textContent = form.id === "login-form" ? "Signing in…" : "Creating account…";
  message.hidden = true;

  try {
    let response;
    try {
      response = await fetch(form.dataset.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (error) {
      throw new Error("Cannot reach the Flask API. Start Backend\\app.py and open http://127.0.0.1:5000/login.");
    }

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      throw new Error(
        `The login service returned HTTP ${response.status} instead of JSON. Start Backend\\app.py and open http://127.0.0.1:5000/login (not a static-file server).`
      );
    }

    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new Error("The Flask API returned malformed JSON. Check the server console and try again.");
    }
    if (!result || typeof result !== "object") throw new Error("The Flask API returned malformed JSON.");
    if (!response.ok) throw new Error(result.error || "Unable to authenticate. Please try again.");
    window.location.assign("/");
  } catch (error) {
    showAuthMessage(error instanceof Error ? error.message : "Unable to reach the server. Please try again.");
    submitButton.disabled = false;
    submitButton.textContent = originalText;
  }
});
