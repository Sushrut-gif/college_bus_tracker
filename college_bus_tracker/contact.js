(() => {
    const form = document.getElementById("contact-form");
    const message = document.getElementById("contact-message");

    if (!form || !message) return;

    function setMessage(text, tone) {
        message.textContent = text;
        message.className = `message ${tone}`;
    }

    function isValidEmail(email) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    }

    form.addEventListener("submit", (event) => {
        event.preventDefault();

        const name = document.getElementById("contact-name")?.value.trim() || "";
        const email = document.getElementById("contact-email")?.value.trim() || "";
        const description = document.getElementById("contact-description")?.value.trim() || "";

        if (!name || !email || !description) {
            setMessage("Name, email, and description are required.", "warn");
            return;
        }

        if (!isValidEmail(email)) {
            setMessage("Please enter a valid email address.", "warn");
            return;
        }

        const payload = {
            name,
            email,
            description,
            createdAt: Date.now()
        };

        const existing = JSON.parse(localStorage.getItem("collegeBusTrackerContacts") || "[]");
        existing.push(payload);
        localStorage.setItem("collegeBusTrackerContacts", JSON.stringify(existing));

        form.reset();
        setMessage("Your request has been submitted successfully.", "success");
    });
})();
