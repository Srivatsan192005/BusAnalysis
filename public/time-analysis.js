const BASE_URL = "http://localhost:5000";
const TIME_SLOTS = ["4-7 AM", "7-11 AM", "11-3 PM", "3-6 PM", "6-12 PM"];
const SLOT_COLORS = ["#0f766e", "#1d4ed8", "#16a34a", "#f59e0b", "#ef4444"];
const MAX_PLAN_ROWS = 30;

let timeSlotPieChart;
let latestDate = "";
let isLoading = false;

document.addEventListener("DOMContentLoaded", () => {
    bindFilterActions();
    loadRouteOptions();

    loadLatestDate()
        .finally(() => loadTimeAnalysis());
});

function bindFilterActions() {
    const applyButton = document.getElementById("applyFilters");
    const resetButton = document.getElementById("resetFilters");
    const routeFilter = document.getElementById("routeFilter");
    const timeSlotFilter = document.getElementById("timeSlotFilter");
    const dateFilter = document.getElementById("dateFilter");

    if (applyButton) {
        applyButton.addEventListener("click", loadTimeAnalysis);
    }

    if (resetButton) {
        resetButton.addEventListener("click", () => {
            if (routeFilter) routeFilter.value = "";
            if (timeSlotFilter) timeSlotFilter.value = "";
            if (dateFilter) {
                dateFilter.value = latestDate || "";
            }
            loadTimeAnalysis();
        });
    }

    [routeFilter, timeSlotFilter, dateFilter].forEach(control => {
        if (!control) return;
        control.addEventListener("change", () => {
            loadTimeAnalysis();
        });
    });
}

function loadRouteOptions() {
    fetch(`${BASE_URL}/api/routes`)
        .then(res => res.json())
        .then(routes => {
            const select = document.getElementById("routeFilter");
            select.innerHTML = '<option value="">All routes</option>';

            routes.forEach(route => {
                const option = document.createElement("option");
                option.value = route.route_id;
                option.textContent = `${route.source} -> ${route.destination}`;
                select.appendChild(option);
            });
        })
        .catch(err => console.error("Route options error:", err));
}

function loadLatestDate() {
    return fetch(`${BASE_URL}/api/time-latest-date`)
        .then(res => res.json())
        .then(data => {
            if (data.latestDate) {
                latestDate = data.latestDate;
                const dateFilter = document.getElementById("dateFilter");
                if (dateFilter) {
                    dateFilter.value = data.latestDate;
                    dateFilter.max = data.latestDate;
                }
                document.getElementById("filtersMeta").textContent = `Latest data: ${data.latestDate}`;
                document.getElementById("kpiDate").textContent = `Latest: ${data.latestDate}`;
            }
        })
        .catch(err => console.error("Latest date error:", err));
}

function loadTimeAnalysis() {
    if (isLoading) return;
    isLoading = true;
    setLoadingState();

    const filters = getFilters();
    const query = buildQueryParams(filters);

    fetch(`${BASE_URL}/api/time-analysis-data${query ? `?${query}` : ""}`)
        .then(res => res.json())
        .then(data => {
            const timeSlotTotals = normalizeTimeSlotTotals(data.timeSlotTotals || []);
            const routeSummaries = buildRouteSummaries(data.routes || [], data.routeTime || []);

            updateKpis(timeSlotTotals, routeSummaries);
            updateTimeSlotTable(timeSlotTotals);
            updateTimeSlotPie(timeSlotTotals);
            updateRouteTimeTable(routeSummaries);
            updateTimeSlotHeatmap(routeSummaries);
            updateCapacityTable(routeSummaries);
            updateBusPlanTable(routeSummaries);
            updateSuggestions(routeSummaries, timeSlotTotals);
        })
        .catch(err => console.error("Time analysis error:", err))
        .finally(() => {
            isLoading = false;
        });
}

function setLoadingState() {
    const timeSlotBody = document.querySelector("#timeSlotTable tbody");
    if (timeSlotBody) {
        timeSlotBody.innerHTML = '<tr><td colspan="2" class="empty-state">Loading data...</td></tr>';
    }

    const routeTimeBody = document.querySelector("#routeTimeTable tbody");
    if (routeTimeBody) {
        routeTimeBody.innerHTML = '<tr><td colspan="7" class="empty-state">Loading data...</td></tr>';
    }

    const busPlanBody = document.querySelector("#busPlanTable tbody");
    if (busPlanBody) {
        busPlanBody.innerHTML = '<tr><td colspan="6" class="empty-state">Loading data...</td></tr>';
    }

    const tableBody = document.querySelector("#capacityTable tbody");
    tableBody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading data...</td></tr>';

    const suggestionsList = document.getElementById("suggestionsList");
    suggestionsList.innerHTML = '<div class="empty-state">Generating insights...</div>';

    const heatmap = document.getElementById("timeSlotHeatmap");
    if (heatmap) {
        heatmap.innerHTML = '<div class="empty-state">Loading heatmap...</div>';
    }
}

function getFilters() {
    return {
        routeId: document.getElementById("routeFilter").value || "",
        date: document.getElementById("dateFilter").value || "",
        timeSlot: document.getElementById("timeSlotFilter").value || ""
    };
}

function buildQueryParams(filters) {
    const params = new URLSearchParams();
    if (filters.routeId) params.set("routeId", filters.routeId);
    if (filters.date) params.set("date", filters.date);
    if (filters.timeSlot) params.set("timeSlot", filters.timeSlot);
    return params.toString();
}

function normalizeTimeSlotTotals(rawTotals) {
    const totals = {};
    TIME_SLOTS.forEach(slot => {
        totals[slot] = 0;
    });

    rawTotals.forEach(row => {
        if (row.time_slot && totals.hasOwnProperty(row.time_slot)) {
            totals[row.time_slot] = Number(row.totalTickets || 0);
        }
    });

    return totals;
}

function buildRouteSummaries(routes, routeTime) {
    const timeByRoute = new Map();

    routeTime.forEach(row => {
        if (!row.time_slot) return;
        const routeKey = String(row.route_id);
        if (!timeByRoute.has(routeKey)) {
            timeByRoute.set(routeKey, {});
        }
        timeByRoute.get(routeKey)[row.time_slot] = Number(row.tickets_sold || 0);
    });

    return routes.map(route => {
        const routeKey = String(route.route_id);
        const slots = {};
        TIME_SLOTS.forEach(slot => {
            slots[slot] = 0;
        });

        const existing = timeByRoute.get(routeKey);
        if (existing) {
            TIME_SLOTS.forEach(slot => {
                if (existing[slot] !== undefined) {
                    slots[slot] = Number(existing[slot]);
                }
            });
        }

        const busCapacity = Number(route.bus_capacity || 0);
        const numBuses = Number(route.num_buses || 0);
        const totalTickets = TIME_SLOTS.reduce((sum, slot) => sum + slots[slot], 0);
        const capacity = busCapacity * numBuses;
        const loadPct = capacity ? (totalTickets / capacity) * 100 : 0;
        const peakSlot = findPeakSlot(slots);

        return {
            routeId: route.route_id,
            routeName: `${route.source} -> ${route.destination}`,
            slots,
            totalTickets,
            capacity,
            busCapacity,
            numBuses,
            loadPct,
            peakSlot
        };
    });
}

function findPeakSlot(slots) {
    let bestSlot = "--";
    let bestValue = 0;

    TIME_SLOTS.forEach(slot => {
        const value = slots[slot] || 0;
        if (value > bestValue) {
            bestValue = value;
            bestSlot = slot;
        }
    });

    return { slot: bestSlot, value: bestValue };
}

function updateKpis(timeSlotTotals, routeSummaries) {
    const totalTickets = TIME_SLOTS.reduce((sum, slot) => sum + timeSlotTotals[slot], 0);
    document.getElementById("kpiTickets").textContent = totalTickets.toLocaleString();

    const peakSlot = findPeakSlot(timeSlotTotals);
    document.getElementById("kpiPeakSlot").textContent = peakSlot.value ? peakSlot.slot : "--";

    const crowded = routeSummaries
        .filter(route => route.capacity > 0)
        .sort((a, b) => b.loadPct - a.loadPct)[0];

    if (crowded) {
        document.getElementById("kpiCrowded").textContent = crowded.routeName;
        document.getElementById("kpiCrowdedMeta").textContent = `Load: ${crowded.loadPct.toFixed(1)}%`;
    } else {
        document.getElementById("kpiCrowded").textContent = "--";
        document.getElementById("kpiCrowdedMeta").textContent = "Load: --";
    }
}

function updateTimeSlotTable(timeSlotTotals) {
    const tableBody = document.querySelector("#timeSlotTable tbody");
    if (!tableBody) return;

    const rows = TIME_SLOTS.map(slot => {
        const value = timeSlotTotals[slot] || 0;
        return `<tr><td>${slot}</td><td>${value.toLocaleString()}</td></tr>`;
    });

    tableBody.innerHTML = rows.join("");
}

function updateTimeSlotPie(timeSlotTotals) {
    const dataValues = TIME_SLOTS.map(slot => timeSlotTotals[slot]);
    const total = dataValues.reduce((sum, value) => sum + value, 0);

    const titleText = total ? "Ticket Share by Time Slot" : "No ticket data for the selected filters";

    if (!timeSlotPieChart) {
        timeSlotPieChart = new Chart(document.getElementById("timeSlotPieChart"), {
            type: "pie",
            data: {
                labels: TIME_SLOTS,
                datasets: [
                    {
                        data: dataValues,
                        backgroundColor: SLOT_COLORS,
                        borderWidth: 2,
                        borderColor: "#ffffff"
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                plugins: {
                    legend: { position: "bottom" },
                    title: {
                        display: true,
                        text: titleText
                    }
                }
            }
        });
        return;
    }

    timeSlotPieChart.data.labels = TIME_SLOTS;
    timeSlotPieChart.data.datasets[0].data = dataValues;
    timeSlotPieChart.options.plugins.title.text = titleText;
    timeSlotPieChart.update("none");
}

function updateRouteTimeTable(routeSummaries) {
    const tableBody = document.querySelector("#routeTimeTable tbody");
    if (!tableBody) return;

    if (!routeSummaries.length) {
        tableBody.innerHTML = '<tr><td colspan="7" class="empty-state">No routes match the current filters.</td></tr>';
        return;
    }

    const rows = routeSummaries.map(route => {
        const slotCells = TIME_SLOTS.map(slot => {
            const value = route.slots[slot] || 0;
            const isPeak = route.peakSlot.value && route.peakSlot.slot === slot;
            const cellClass = isPeak ? "peak-cell" : "";
            return `<td class="${cellClass}">${value.toLocaleString()}</td>`;
        }).join("");

        return `
            <tr>
                <td>${route.routeName}</td>
                ${slotCells}
                <td>${route.totalTickets.toLocaleString()}</td>
            </tr>
        `;
    });

    tableBody.innerHTML = rows.join("");
}

function updateTimeSlotHeatmap(routeSummaries) {
    const heatmap = document.getElementById("timeSlotHeatmap");
    if (!heatmap) return;

    if (!routeSummaries.length) {
        heatmap.innerHTML = '<div class="empty-state">No routes match the current filters.</div>';
        return;
    }

    const routes = routeSummaries.map(route => {
        const total = TIME_SLOTS.reduce((sum, slot) => sum + (route.slots[slot] || 0), 0);
        return {
            routeName: route.routeName,
            slots: route.slots,
            total
        };
    });

    const sorted = routes.sort((a, b) => b.total - a.total).slice(0, 12);
    const maxValue = Math.max(
        0,
        ...sorted.flatMap(route => TIME_SLOTS.map(slot => route.slots[slot] || 0))
    );

    heatmap.innerHTML = "";
    heatmap.style.gridTemplateColumns = `minmax(180px, 1.4fr) repeat(${TIME_SLOTS.length}, minmax(90px, 1fr))`;

    heatmap.appendChild(buildHeatCell("Route", "heat-header"));
    TIME_SLOTS.forEach(slot => {
        heatmap.appendChild(buildHeatCell(slot, "heat-header"));
    });

    sorted.forEach(route => {
        heatmap.appendChild(buildHeatCell(route.routeName, "heat-route"));
        TIME_SLOTS.forEach(slot => {
            const value = route.slots[slot] || 0;
            const level = getHeatLevel(value, maxValue);
            heatmap.appendChild(buildHeatCell(value.toLocaleString(), `heat-cell heat-${level}`));
        });
    });
}

function buildHeatCell(text, className) {
    const cell = document.createElement("div");
    cell.className = className;
    cell.textContent = text;
    return cell;
}

function getHeatLevel(value, maxValue) {
    if (!maxValue) return "low";
    const ratio = value / maxValue;
    if (ratio >= 0.66) return "high";
    if (ratio >= 0.33) return "medium";
    return "low";
}

function updateCapacityTable(routeSummaries) {
    const tableBody = document.querySelector("#capacityTable tbody");

    if (!routeSummaries.length) {
        tableBody.innerHTML = '<tr><td colspan="5" class="empty-state">No routes match the current filters.</td></tr>';
        return;
    }

    const rows = routeSummaries.map(route => {
        const status = getLoadStatus(route.loadPct);
        const peakLabel = route.peakSlot.value ? route.peakSlot.slot : "--";
        const peakBadge = route.peakSlot.value ? '<span class="badge">Peak Hour</span>' : "";

        return `
            <tr>
                <td>${route.routeName}</td>
                <td>${route.capacity.toLocaleString()}</td>
                <td>${route.totalTickets.toLocaleString()}</td>
                <td><span class="status-pill ${status.className}">${status.label} ${route.loadPct.toFixed(1)}%</span></td>
                <td>${peakBadge} ${peakLabel}</td>
            </tr>
        `;
    });

    tableBody.innerHTML = rows.join("");
}

function updateBusPlanTable(routeSummaries) {
    const tableBody = document.querySelector("#busPlanTable tbody");
    if (!tableBody) return;

    const planRows = [];

    routeSummaries.forEach(route => {
        if (!route.busCapacity) return;
        TIME_SLOTS.forEach(slot => {
            const tickets = route.slots[slot] || 0;
            if (!tickets) return;

            const recommended = Math.ceil(tickets / route.busCapacity);
            const change = recommended - route.numBuses;

            planRows.push({
                routeName: route.routeName,
                slot,
                tickets,
                recommended,
                current: route.numBuses,
                change
            });
        });
    });

    if (!planRows.length) {
        tableBody.innerHTML = '<tr><td colspan="6" class="empty-state">No allocation data for the selected filters.</td></tr>';
        return;
    }

    planRows.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    const trimmed = planRows.length > MAX_PLAN_ROWS;
    const displayRows = trimmed ? planRows.slice(0, MAX_PLAN_ROWS) : planRows;

    const busPlanSub = document.getElementById("busPlanSub");
    if (busPlanSub) {
        busPlanSub.textContent = trimmed
            ? `Showing top ${MAX_PLAN_ROWS} slot gaps by buses.`
            : "Recommended buses per route and time slot.";
    }

    const rows = displayRows.map(row => {
        const changeLabel = row.change > 0 ? `+${row.change}` : `${row.change}`;
        return `
            <tr>
                <td>${row.routeName}</td>
                <td>${row.slot}</td>
                <td>${row.tickets.toLocaleString()}</td>
                <td>${row.recommended}</td>
                <td>${row.current}</td>
                <td>${changeLabel}</td>
            </tr>
        `;
    });

    tableBody.innerHTML = rows.join("");
}

function getLoadStatus(loadPct) {
    if (loadPct > 80) {
        return { label: "High", className: "high", color: "#ef4444" };
    }
    if (loadPct >= 50) {
        return { label: "Medium", className: "medium", color: "#f59e0b" };
    }
    return { label: "Low", className: "low", color: "#10b981" };
}

function updateSuggestions(routeSummaries, timeSlotTotals) {
    const suggestions = [];
    const overallPeak = findPeakSlot(timeSlotTotals);

    if (overallPeak.value) {
        suggestions.push({
            text: `Peak congestion detected in ${overallPeak.slot}.`,
            tag: "Peak"
        });
    }

    routeSummaries.forEach(route => {
        if (!route.capacity) return;
        const slotLoads = TIME_SLOTS.map(slot => ({
            slot,
            tickets: route.slots[slot],
            loadPct: route.capacity ? (route.slots[slot] / route.capacity) * 100 : 0
        })).filter(item => item.tickets > 0);

        if (!slotLoads.length) return;

        const highest = slotLoads.reduce((prev, curr) => (curr.loadPct > prev.loadPct ? curr : prev));
        if (highest.loadPct >= 80) {
            suggestions.push({
                text: `Increase buses on ${route.routeName} during ${highest.slot}.`,
                tag: "Capacity"
            });
        }

        const lowest = slotLoads.reduce((prev, curr) => (curr.loadPct < prev.loadPct ? curr : prev));
        if (lowest.loadPct > 0 && lowest.loadPct <= 40) {
            suggestions.push({
                text: `Underutilized route in ${lowest.slot} for ${route.routeName}.`,
                tag: "Utilization"
            });
        }
    });

    const planRows = [];
    routeSummaries.forEach(route => {
        if (!route.busCapacity) return;
        TIME_SLOTS.forEach(slot => {
            const tickets = route.slots[slot] || 0;
            if (!tickets) return;
            const recommended = Math.ceil(tickets / route.busCapacity);
            const change = recommended - route.numBuses;
            if (change === 0) return;
            planRows.push({ routeName: route.routeName, slot, recommended, change });
        });
    });

    planRows.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    planRows.slice(0, 4).forEach(row => {
        const direction = row.change > 0 ? "Increase" : "Reduce";
        const buses = Math.abs(row.change);
        suggestions.push({
            text: `${direction} ${buses} bus(es) on ${row.routeName} during ${row.slot} (target ${row.recommended}).`,
            tag: "Reassign"
        });
    });

    renderSuggestions(deduplicateSuggestions(suggestions).slice(0, 6));
}

function deduplicateSuggestions(items) {
    const seen = new Set();
    return items.filter(item => {
        if (seen.has(item.text)) return false;
        seen.add(item.text);
        return true;
    });
}

function renderSuggestions(items) {
    const list = document.getElementById("suggestionsList");
    list.innerHTML = "";

    if (!items.length) {
        list.innerHTML = '<div class="empty-state">No insights available for the current filters.</div>';
        return;
    }

    items.forEach(item => {
        const card = document.createElement("div");
        card.className = "suggestion-card";
        card.innerHTML = `
            <div>${item.text}</div>
            <span class="suggestion-tag">${item.tag}</span>
        `;
        list.appendChild(card);
    });
}
