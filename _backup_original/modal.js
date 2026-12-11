/**
 * modal.js — Inventra Custom Modal System
 * Replaces native alert(), confirm(), prompt()
 * No "This page says:" / "github.io says:" header
 *
 * Usage: just add await before every alert/confirm/prompt call
 *   await alert("message")
 *   const yes = await confirm("Are you sure?")
 *   const val = await prompt("Enter value:", "default")
 */

(function () {

  // ── Inject styles once ──
  const style = document.createElement("style");
  style.textContent = `
    /* Overlay */
    #inventra-modal-overlay {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.55);
      backdrop-filter: blur(3px);
      z-index: 99999;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      animation: modal-fade-in 0.15s ease;
    }

    @keyframes modal-fade-in {
      from { opacity: 0; }
      to   { opacity: 1; }
    }

    /* Box */
    #inventra-modal-box {
      background: #fff;
      border-radius: 16px;
      padding: 28px 24px 20px;
      max-width: 380px;
      width: 100%;
      box-shadow: 0 20px 60px rgba(0,0,0,0.25);
      animation: modal-slide-up 0.2s ease;
      font-family: "Segoe UI", Arial, sans-serif;
    }

    @keyframes modal-slide-up {
      from { transform: translateY(20px); opacity: 0; }
      to   { transform: translateY(0);    opacity: 1; }
    }

    /* Icon */
    #inventra-modal-icon {
      font-size: 36px;
      text-align: center;
      margin-bottom: 12px;
    }

    /* Message */
    #inventra-modal-msg {
      font-size: 15px;
      color: #1e293b;
      text-align: center;
      line-height: 1.6;
      margin-bottom: 20px;
      white-space: pre-wrap;
    }

    /* Input (for prompt) */
    #inventra-modal-input {
      width: 100%;
      padding: 11px 14px;
      border: 1.5px solid #cbd5e1;
      border-radius: 10px;
      font-size: 15px;
      margin-bottom: 18px;
      outline: none;
      box-sizing: border-box;
      transition: border-color 0.2s;
      color: #1e293b;
    }

    #inventra-modal-input:focus {
      border-color: #2563eb;
      box-shadow: 0 0 0 3px rgba(37,99,235,0.15);
    }

    /* Buttons row */
    #inventra-modal-btns {
      display: flex;
      gap: 10px;
      justify-content: center;
    }

    .inventra-modal-btn {
      flex: 1;
      padding: 11px 16px;
      border: none;
      border-radius: 10px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.15s, box-shadow 0.15s, opacity 0.15s;
    }

    .inventra-modal-btn:hover {
      transform: translateY(-1px);
      opacity: 0.92;
    }

    .inventra-modal-btn:active {
      transform: scale(0.97);
    }

    /* OK / Confirm button */
    .inventra-btn-ok {
      background: linear-gradient(135deg, #2563eb, #1d4ed8);
      color: #fff;
      box-shadow: 0 4px 12px rgba(37,99,235,0.3);
    }

    /* Cancel button */
    .inventra-btn-cancel {
      background: #f1f5f9;
      color: #475569;
    }

    .inventra-btn-cancel:hover {
      background: #e2e8f0;
    }

    /* Danger variant (for destructive confirms) */
    .inventra-btn-danger {
      background: linear-gradient(135deg, #dc2626, #b91c1c);
      color: #fff;
      box-shadow: 0 4px 12px rgba(220,38,38,0.3);
    }
  `;
  document.head.appendChild(style);

  // ── Helper: pick icon based on message content ──
  function getIcon(msg, type) {
    if (type === "prompt") return "✏️";
    const m = (msg || "").toLowerCase();
    if (m.includes("delete") || m.includes("reset") || m.includes("are you sure"))
      return "⚠️";
    if (m.includes("error") || m.includes("failed") || m.includes("invalid") ||
        m.includes("❌"))
      return "❌";
    if (m.includes("success") || m.includes("✅") || m.includes("cleared") ||
        m.includes("synced"))
      return "✅";
    if (m.includes("offline") || m.includes("internet") || m.includes("connection"))
      return "📶";
    if (m.includes("sale") || m.includes("paid") || m.includes("payment"))
      return "💳";
    if (m.includes("stock") || m.includes("product"))
      return "📦";
    if (type === "confirm") return "🤔";
    return "💬";
  }

  // ── Core: show a modal, return a Promise ──
  function showModal({ type, message, defaultValue = "" }) {
    return new Promise(resolve => {

      // Build overlay
      const overlay = document.createElement("div");
      overlay.id = "inventra-modal-overlay";

      // Detect if this is a destructive action
      const isDanger =
        (message || "").toLowerCase().includes("delete") ||
        (message || "").toLowerCase().includes("reset") ||
        (message || "").toLowerCase().includes("are you sure");

      const promptInput = type === "prompt"
        ? `<input
             id="inventra-modal-input"
             type="text"
             value="${defaultValue}"
             placeholder="Enter value..."
             autocomplete="off"
           >`
        : "";

      const cancelBtn = (type === "confirm" || type === "prompt")
        ? `<button class="inventra-modal-btn inventra-btn-cancel" id="inventra-btn-cancel">
             Cancel
           </button>`
        : "";

      const okClass = isDanger && type === "confirm"
        ? "inventra-btn-danger"
        : "inventra-btn-ok";

      const okLabel = type === "confirm"
        ? (isDanger ? "Delete" : "Yes")
        : "OK";

      overlay.innerHTML = `
        <div id="inventra-modal-box">
          <div id="inventra-modal-icon">${getIcon(message, type)}</div>
          <div id="inventra-modal-msg">${message || ""}</div>
          ${promptInput}
          <div id="inventra-modal-btns">
            ${cancelBtn}
            <button class="inventra-modal-btn ${okClass}" id="inventra-btn-ok">
              ${okLabel}
            </button>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);

      // Focus input or OK button
      const input  = overlay.querySelector("#inventra-modal-input");
      const btnOk  = overlay.querySelector("#inventra-btn-ok");
      const btnCan = overlay.querySelector("#inventra-btn-cancel");

      if (input) {
        input.focus();
        // Select all text for easy replacement
        input.select();
      } else {
        btnOk.focus();
      }

      // ── Close and resolve ──
      function close(result) {
        overlay.style.animation = "modal-fade-in 0.1s ease reverse";
        setTimeout(() => {
          overlay.remove();
          resolve(result);
        }, 100);
      }

      btnOk.addEventListener("click", () => {
        if (type === "prompt") {
          close(input.value);
        } else if (type === "confirm") {
          close(true);
        } else {
          close(undefined); // alert
        }
      });

      if (btnCan) {
        btnCan.addEventListener("click", () => {
          close(type === "prompt" ? null : false);
        });
      }

      // Enter key submits, Escape cancels
      overlay.addEventListener("keydown", e => {
        if (e.key === "Enter" && type !== "prompt") {
          btnOk.click();
        } else if (e.key === "Enter" && type === "prompt") {
          btnOk.click();
        } else if (e.key === "Escape") {
          if (btnCan) btnCan.click();
          else btnOk.click();
        }
      });

      // Click outside to dismiss (alert only)
      if (type === "alert") {
        overlay.addEventListener("click", e => {
          if (e.target === overlay) btnOk.click();
        });
      }
    });
  }

  // ── Override native functions ──

  window.alert = function (message) {
    return showModal({ type: "alert", message: String(message ?? "") });
  };

  window.confirm = function (message) {
    return showModal({ type: "confirm", message: String(message ?? "") });
  };

  window.prompt = function (message, defaultValue) {
    return showModal({
      type: "prompt",
      message: String(message ?? ""),
      defaultValue: String(defaultValue ?? "")
    });
  };

})();