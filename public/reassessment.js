const BASE_URL = "http://localhost:5000";

document.addEventListener("DOMContentLoaded", () => {
    loadAvailableWeeks();
    loadRoutes();
    loadHistory();
});

function loadAvailableWeeks() {
    fetch(`${BASE_URL}/api/available-weeks`)
        .then(res => res.json())
        .then(weeks => {
            const weekSelect = document.getElementById("weekSelect");
            weekSelect.innerHTML = '<option value="">Select week</option>';

            weeks.forEach(week => {
                const option = document.createElement("option");
                option.value = week.value;
                option.textContent = week.label;
                weekSelect.appendChild(option);
            });

            if (weeks.length > 0) {
                weekSelect.value = weeks[0].value;
            }
        })
        .catch(err => console.error("Weeks Error:", err));
}

function loadRoutes() {
    fetch(`${BASE_URL}/api/routes`)
        .then(res => res.json())
        .then(routes => {
            console.log("Routes loaded:", routes);
            const fromSelect = document.getElementById("fromRoute");
            const toSelect = document.getElementById("toRoute");

            fromSelect.innerHTML = '<option value="">Select Route</option>';
            toSelect.innerHTML = '<option value="">Select Route</option>';

            routes.forEach(route => {
                const option = document.createElement("option");
                option.value = route.route_id;
                option.textContent = `${route.source} → ${route.destination} (Buses: ${route.num_buses})`;

                fromSelect.appendChild(option.cloneNode(true));
                toSelect.appendChild(option);
            });
        })
        .catch(err => console.error("Routes Error:", err));
}

function loadHistory() {
    fetch(`${BASE_URL}/api/reassignment-history`)
        .then(res => res.json())
        .then(history => {
            const tbody = document.querySelector("#historyTable tbody");
            tbody.innerHTML = "";

            if (history.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" style="text-align:center">No reassignment history</td></tr>';
                return;
            }

            history.forEach(row => {
                const tr = document.createElement("tr");
                tr.innerHTML = `
                    <td>${row.from_route}</td>
                    <td>${row.to_route}</td>
                    <td>${row.buses_assigned}</td>
                    <td>${new Date(row.assigned_on).toLocaleString()}</td>
                `;
                tbody.appendChild(tr);
            });
        })
        .catch(err => console.error("History Error:", err));
}

document.getElementById("reassignForm").addEventListener("submit", (e) => {
    e.preventDefault();

    const fromRoute = document.getElementById("fromRoute").value;
    const toRoute = document.getElementById("toRoute").value;
    const buses = parseInt(document.getElementById("buses").value);
    const week = document.getElementById("weekSelect").value;

    if (!fromRoute || !toRoute) {
        showMessage("Please select both routes", "error");
        return;
    }

    if (!week) {
        showMessage("Please select a week", "error");
        return;
    }

    if (fromRoute === toRoute) {
        showMessage("Cannot reassign to same route!", "error");
        return;
    }

    fetch(`${BASE_URL}/api/reassign-buses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromRoute, toRoute, buses, week })
    })
    .then(res => res.json())
    .then(data => {
        if (data.message) {
            showMessage(data.message, "success");
            document.getElementById("reassignForm").reset();
            loadRoutes();
            loadHistory();
        } else {
            showMessage(data.error, "error");
        }
    })
    .catch(err => {
        showMessage("Error: " + err.message, "error");
    });
});

function showMessage(text, type) {
    const msgDiv = document.getElementById("message");
    msgDiv.textContent = text;
    msgDiv.className = `message ${type}`;
    setTimeout(() => {
        msgDiv.className = "message";
    }, 5000);
}
