(() => {
    const root = document.querySelector(".chatbot");
    if (!root) return;

    const toggleBtn = document.getElementById("chatToggle");
    const closeBtn = document.getElementById("chatClose");
    const messages = document.getElementById("chatMessages");
    const form = document.getElementById("chatForm");
    const input = document.getElementById("chatInput");
    const sendBtn = document.getElementById("chatSend");

    if (!toggleBtn || !closeBtn || !messages || !form || !input || !sendBtn) return;

    const state = {
        open: false,
        busy: false,
        history: []
    };

    const MAX_HISTORY = 8;
    const MAX_MESSAGE_LENGTH = 1000;

    function setOpen(open) {
        state.open = open;
        root.dataset.open = open ? "true" : "false";
        if (open) {
            ensureWelcome();
            setTimeout(() => input.focus(), 0);
        }
    }

    function setBusy(busy) {
        state.busy = busy;
        input.disabled = busy;
        sendBtn.disabled = busy;
        sendBtn.textContent = busy ? "Sending..." : "Send";
    }

    function addMessage(role, text) {
        const item = document.createElement("div");
        item.className = `chat-message ${role}`;
        item.textContent = text;
        messages.appendChild(item);
        messages.scrollTop = messages.scrollHeight;
    }

    function getFriendlyErrorMessage(error) {
        const message = error && error.message ? error.message : "";
        if (!message) {
            return "Chat service is unavailable. Please try again.";
        }
        if (/failed to fetch|networkerror|network request failed/i.test(message)) {
            return "Chat service is not reachable. Make sure the server is running.";
        }
        return message;
    }

    function ensureWelcome() {
        if (messages.children.length === 0) {
            addMessage(
                "assistant",
                "Ask about routes, demand, capacity, or time slots. I will answer only from current bus data."
            );
        }
    }

    async function fetchChatReply(message) {
        const history = state.history.slice(-MAX_HISTORY);
        const response = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                message,
                history,
                page: window.location.pathname
            })
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            const info = error && error.error ? error.error : "Chat request failed.";
            throw new Error(info);
        }

        const data = await response.json();
        if (!data || !data.reply) {
            throw new Error("Empty chat response.");
        }

        return data.reply;
    }

    toggleBtn.addEventListener("click", () => {
        setOpen(!state.open);
    });

    closeBtn.addEventListener("click", () => {
        setOpen(false);
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (state.busy) return;

        const raw = input.value.trim();
        if (!raw) return;

        const text = raw.slice(0, MAX_MESSAGE_LENGTH);
        input.value = "";
        addMessage("user", text);
        state.history.push({ role: "user", text });

        setBusy(true);
        const loading = document.createElement("div");
        loading.className = "chat-message system";
        loading.textContent = "Working on it...";
        messages.appendChild(loading);
        messages.scrollTop = messages.scrollHeight;

        try {
            const reply = await fetchChatReply(text);
            loading.remove();
            addMessage("assistant", reply);
            state.history.push({ role: "assistant", text: reply });
        } catch (error) {
            loading.remove();
            addMessage("assistant", getFriendlyErrorMessage(error));
            console.error(error);
        } finally {
            setBusy(false);
        }
    });

    setOpen(false);
})();
