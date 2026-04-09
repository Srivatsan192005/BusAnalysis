// Base URL
const BASE_URL = "http://localhost:5000";
let routeAnalysisData = [];
const HOLIDAY_SLOTS = [
    "PEAK_MORNING",
    "MORNING",
    "AFTERNOON",
    "EVENING_PEAK",
    "NIGHT",
    "LATE_NIGHT"
];
const HOLIDAY_SLOT_META = {
    PEAK_MORNING: { label: "Peak morning (4-7)", sample: "6 AM" },
    MORNING: { label: "Morning (8-11)", sample: "9 AM" },
    AFTERNOON: { label: "Afternoon (12-15)", sample: "1 PM" },
    EVENING_PEAK: { label: "Evening peak (16-19)", sample: "6 PM" },
    NIGHT: { label: "Night (20-23)", sample: "9 PM" },
    LATE_NIGHT: { label: "Late night (0-3)", sample: "1 AM" }
};
const HOLIDAY_PERIOD_LABELS = {
    PRE_HOLIDAY: "Pre-holiday",
    HOLIDAY: "Holiday",
    POST_HOLIDAY: "Post-holiday"
};
const HOLIDAY_DAY_OFFSETS = [-7, -6, -5, -4, -3, -2, -1, 0, 1, 2];
let holidayLineChart;
let holidayBarChart;
let holidayLoading = false;

// =============================
// LOAD DASHBOARD
// =============================
document.addEventListener("DOMContentLoaded", () => {
    refreshDashboard();

    document.getElementById("analyzeBtn").addEventListener("click", loadWeekAnalysis);
    initHolidayModule();
});

function refreshDashboard() {
    loadAvailableWeeks();
    loadSummary();
    loadRouteAnalysis();
}

// =============================
// LOAD AVAILABLE WEEKS
// =============================
function loadAvailableWeeks() {
    fetch(`${BASE_URL}/api/available-weeks`)
        .then(res => res.json())
        .then(weeks => {
            const select = document.getElementById("weekSelect");
            select.innerHTML = '<option value="">Select week</option>';

            if (weeks.length === 0) {
                select.innerHTML = '<option value="">No weeks available</option>';
                return;
            }
            
            weeks.forEach(week => {
                const option = document.createElement("option");
                option.value = week.value;
                option.textContent = week.label;
                select.appendChild(option);
            });

            select.value = weeks[0].value;
        })
        .catch(err => {
            console.error("Weeks Error:", err);
            document.getElementById("weekSelect").innerHTML = '<option value="">Error loading weeks</option>';
        });
}

// =============================
// WEEK-WISE ANALYSIS
// =============================
function loadWeekAnalysis() {
    const selectedWeek = document.getElementById("weekSelect").value;
    
    if (!selectedWeek) {
        alert("Please select a week");
        return;
    }

    fetch(`${BASE_URL}/api/weekwise-occupancy?week=${selectedWeek}`)
        .then(res => res.json())
        .then(data => {
            const section = document.getElementById("weekAnalysisSection");
            const results = document.getElementById("weekAnalysisResults");
            
            section.style.display = "block";
            results.innerHTML = "";

            if (!data.analysis || data.analysis.length === 0) {
                results.innerHTML = "<p>No data available for this week.</p>";
                return;
            }

            data.analysis.forEach(route => {
                const card = document.createElement("div");
                card.className = `route-analysis-card ${route.action}`;
                
                card.innerHTML = `
                    <div class="route-name">${route.route}</div>
                    <div class="bus-info">
                        <span class="label">Weekly Tickets</span>
                        <span class="value">${route.weeklyTickets}</span>
                    </div>
                    <div class="bus-info">
                        <span class="label">Avg Daily</span>
                        <span class="value">${route.avgDailyTickets}</span>
                    </div>
                    <div class="bus-info">
                        <span class="label">Occupancy</span>
                        <span class="value">${route.occupancy}%</span>
                    </div>
                    <div class="bus-info">
                        <span class="label">Status</span>
                        <span class="value status-${route.action}">${route.status}</span>
                    </div>
                    <div class="bus-info">
                        <span class="label">Current Buses</span>
                        <span class="value">${route.currentBuses}</span>
                    </div>
                    <div class="action-badge ${route.action}">
                        ${route.action === 'add' ? `Add ${route.busChange} Bus(es)` : 
                          route.action === 'reduce' ? `Reduce ${route.busChange} Bus(es)` : 
                          'Optimal'}
                    </div>
                `;
                
                results.appendChild(card);
            });

            // Add strategic suggestions
            if (data.suggestions && data.suggestions.length > 0) {
                const suggestionsDiv = document.createElement("div");
                suggestionsDiv.className = "strategic-suggestions";
                suggestionsDiv.innerHTML = '<h3>Strategic Bus Transfer Recommendations</h3>';
                
                data.suggestions.forEach(sug => {
                    const sugCard = document.createElement("div");
                    sugCard.className = "suggestion-card";
                    sugCard.innerHTML = `
                        <div class="transfer-header">
                            <span class="transfer-label">TRANSFER</span>
                            <span class="bus-count">${sug.buses} Bus(es)</span>
                        </div>
                        <div class="transfer-flow">
                            <div class="route-box from">
                                <div class="route-label">FROM (Underutilized)</div>
                                <div class="route-name">${sug.from}</div>
                            </div>
                            <div class="arrow">→</div>
                            <div class="route-box to">
                                <div class="route-label">TO (Overutilized)</div>
                                <div class="route-name">${sug.to}</div>
                            </div>
                        </div>
                    `;
                    suggestionsDiv.appendChild(sugCard);
                });
                
                results.appendChild(suggestionsDiv);
            }

            section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        })
        .catch(err => console.error("Week Analysis Error:", err));
}

// =============================
// 1️⃣ SUMMARY CARDS
// =============================
function loadSummary() {
    fetch(`${BASE_URL}/api/summary`)
        .then(res => res.json())
        .then(data => {
            document.getElementById("totalRoutes").innerText = data.totalRoutes;
            document.getElementById("totalBuses").innerText = data.totalBuses;
            document.getElementById("totalTickets").innerText = data.totalTickets.toLocaleString();
        })
        .catch(err => console.error("Summary Error:", err));
}

// =============================
// 2️⃣ ROUTE ANALYSIS
// =============================
function loadRouteAnalysis() {
    fetch(`${BASE_URL}/api/route-analysis`)
        .then(res => res.json())
        .then(data => {
            routeAnalysisData = data;
            renderRouteTable(data);
        })
        .catch(err => console.error("Route Analysis Error:", err));
}

function renderRouteTable(data) {
    const tableBody = document.querySelector("#routeTable tbody");
    tableBody.innerHTML = "";

    if (!data.length) {
        tableBody.innerHTML = '<tr><td colspan="4" class="empty-state">No routes match your search.</td></tr>';
        return;
    }

    data.forEach(route => {
        const row = `
            <tr>
                <td>${route.route}</td>
                <td>${route.busCapacity}</td>
                <td>${route.numBuses}</td>
                <td>${route.totalCapacity}</td>
            </tr>
        `;
        tableBody.innerHTML += row;
    });
}

// =============================
// HOLIDAY RUSH ANALYSIS
// =============================
function initHolidayModule() {
    const select = document.getElementById("holidaySelect");
    const analyzeBtn = document.getElementById("holidayAnalyzeBtn");

    if (!select || !analyzeBtn) return;

    analyzeBtn.addEventListener("click", loadHolidayAnalysis);
    select.addEventListener("change", () => {
        if (select.value) {
            loadHolidayAnalysis();
        }
    });

    loadHolidayOptions();
}

function loadHolidayOptions() {
    const select = document.getElementById("holidaySelect");
    if (!select) return;

    fetch(`${BASE_URL}/api/holidays`)
        .then(res => res.json())
        .then(holidays => {
            select.innerHTML = "";

            if (!holidays.length) {
                select.innerHTML = '<option value="">No holidays available</option>';
                updateHolidayMeta(null);
                setHolidayEmptyState("Holiday data not available.");
                return;
            }

            holidays.forEach(holiday => {
                const option = document.createElement("option");
                option.value = holiday.holiday_id;
                option.textContent = `${holiday.holiday_name} (${holiday.holiday_date})`;
                option.dataset.holidayName = holiday.holiday_name;
                option.dataset.holidayDate = holiday.holiday_date;
                select.appendChild(option);
            });

            select.value = holidays[0].holiday_id;
            updateHolidayMeta(select.options[select.selectedIndex]);
            loadHolidayAnalysis();
        })
        .catch(err => {
            console.error("Holiday list error:", err);
            select.innerHTML = '<option value="">Error loading holidays</option>';
            setHolidayEmptyState("Unable to load holiday data.");
        });
}

function loadHolidayAnalysis() {
    if (holidayLoading) return;

    const select = document.getElementById("holidaySelect");
    if (!select || !select.value) {
        setHolidayEmptyState("Select a holiday to view analysis.");
        return;
    }

    holidayLoading = true;
    updateHolidayMeta(select.options[select.selectedIndex]);
    setHolidayLoadingState();

    const holidayId = select.value;
    Promise.all([
        fetchJson(`${BASE_URL}/api/holiday-trends?holidayId=${holidayId}`),
        fetchJson(`${BASE_URL}/api/holiday-timeslots?holidayId=${holidayId}`),
        fetchJson(`${BASE_URL}/api/rush-level?holidayId=${holidayId}`),
        fetchJson(`${BASE_URL}/api/recommendations?holidayId=${holidayId}`),
        fetchJson(`${BASE_URL}/api/holiday-daily-trend?holidayId=${holidayId}`)
    ])
        .then(([trends, timeSlots, rushLevels, recommendations, dailyTrend]) => {
            updateHolidaySummary(trends, timeSlots, recommendations);
            updateHolidayLineChart(dailyTrend);
            updateHolidayBarChart(trends);
            updateHolidayHeatmap(timeSlots);
            updateHolidayInsights(trends, timeSlots, dailyTrend);
            updateHolidayRecommendations(recommendations);
            updateHolidayAlerts(rushLevels);
        })
        .catch(err => {
            console.error("Holiday analysis error:", err);
            setHolidayEmptyState("Unable to load holiday insights.");
        })
        .finally(() => {
            holidayLoading = false;
        });
}

function fetchJson(url) {
    return fetch(url).then(res => {
        if (!res.ok) {
            throw new Error(`Request failed: ${res.status}`);
        }
        return res.json();
    });
}

function updateHolidayMeta(option) {
    const meta = document.getElementById("holidayMeta");
    if (!meta) return;

    if (!option) {
        meta.textContent = "Waiting for holiday data.";
        return;
    }

    const name = option.dataset.holidayName || option.textContent;
    const date = option.dataset.holidayDate || "";
    meta.textContent = `Selected: ${name}${date ? ` on ${date}` : ""}`;
}

function setHolidayLoadingState() {
    const topRoute = document.getElementById("holidayTopRoute");
    const growth = document.getElementById("holidayGrowth");
    const peakTime = document.getElementById("holidayPeakTime");
    const action = document.getElementById("holidaySuggestedAction");

    if (topRoute) topRoute.textContent = "Loading...";
    if (growth) growth.textContent = "...";
    if (peakTime) peakTime.textContent = "...";
    if (action) action.textContent = "...";

    setHolidayPanelList("holidayInsightsList", [{ text: "Generating insights..." }], true);
    setHolidayPanelList("holidayRecommendationsList", [{ text: "Gathering recommendations..." }], true);
    setHolidayPanelList("holidayAlertsList", [{ text: "Checking rush alerts..." }], true);
}

function setHolidayEmptyState(message) {
    const topRoute = document.getElementById("holidayTopRoute");
    const topRouteMeta = document.getElementById("holidayTopRouteMeta");
    const growth = document.getElementById("holidayGrowth");
    const peakTime = document.getElementById("holidayPeakTime");
    const action = document.getElementById("holidaySuggestedAction");

    if (topRoute) topRoute.textContent = "--";
    if (topRouteMeta) topRouteMeta.textContent = "Holiday demand leader";
    if (growth) growth.textContent = "--";
    if (peakTime) peakTime.textContent = "--";
    if (action) action.textContent = "--";

    setHolidayPanelList("holidayInsightsList", [], false, message);
    setHolidayPanelList("holidayRecommendationsList", [], false, message);
    setHolidayPanelList("holidayAlertsList", [], false, message);
}

function buildRouteTotals(trends) {
    const routeMap = new Map();

    (trends || []).forEach(row => {
        const routeKey = String(row.route_id);
        if (!routeMap.has(routeKey)) {
            routeMap.set(routeKey, {
                routeId: row.route_id,
                routeName: row.route_name || `Route ${row.route_id}`,
                totals: { PRE_HOLIDAY: 0, HOLIDAY: 0, POST_HOLIDAY: 0 }
            });
        }
        const entry = routeMap.get(routeKey);
        if (entry.totals[row.period_type] !== undefined) {
            entry.totals[row.period_type] += Number(row.total_tickets || 0);
        }
    });

    return Array.from(routeMap.values());
}

function updateHolidaySummary(trends, timeSlots, recommendations) {
    const routeTotals = buildRouteTotals(trends);
    const totals = routeTotals.reduce(
        (acc, route) => {
            acc.pre += route.totals.PRE_HOLIDAY;
            acc.holiday += route.totals.HOLIDAY;
            acc.post += route.totals.POST_HOLIDAY;
            return acc;
        },
        { pre: 0, holiday: 0, post: 0 }
    );

    const topRoute = [...routeTotals].sort((a, b) => b.totals.HOLIDAY - a.totals.HOLIDAY)[0];
    const topRouteEl = document.getElementById("holidayTopRoute");
    const topRouteMeta = document.getElementById("holidayTopRouteMeta");

    if (topRoute && topRouteEl) {
        topRouteEl.textContent = topRoute.routeName;
        if (topRouteMeta) {
            topRouteMeta.textContent = `Holiday tickets: ${topRoute.totals.HOLIDAY.toLocaleString()}`;
        }
    } else if (topRouteEl) {
        topRouteEl.textContent = "--";
        if (topRouteMeta) {
            topRouteMeta.textContent = "Holiday demand leader";
        }
    }

    const growthEl = document.getElementById("holidayGrowth");
    if (growthEl) {
        if (totals.pre > 0) {
            const growthPct = ((totals.holiday - totals.pre) / totals.pre) * 100;
            const sign = growthPct > 0 ? "+" : "";
            growthEl.textContent = `${sign}${growthPct.toFixed(1)}%`;
        } else {
            growthEl.textContent = "--";
        }
    }

    const peakSlot = findPeakHolidaySlot(timeSlots);
    const peakEl = document.getElementById("holidayPeakTime");
    if (peakEl) {
        peakEl.textContent = peakSlot ? HOLIDAY_SLOT_META[peakSlot].label : "--";
    }

    const actionEl = document.getElementById("holidaySuggestedAction");
    if (actionEl) {
        const pick = pickTopRecommendation(recommendations);
        actionEl.textContent = pick ? formatHolidayRecommendation(pick, false) : "Monitor demand";
    }
}

function pickTopRecommendation(recommendations) {
    if (!Array.isArray(recommendations) || !recommendations.length) return null;

    const withBusChange = recommendations.filter(row => Number(row.bus_change || 0) > 0);
    if (withBusChange.length) {
        return [...withBusChange].sort((a, b) => Number(b.bus_change || 0) - Number(a.bus_change || 0))[0];
    }

    return [...recommendations].sort((a, b) => {
        const deltaA = Math.abs((a.holiday_total || 0) - (a.pre_total || 0));
        const deltaB = Math.abs((b.holiday_total || 0) - (b.pre_total || 0));
        return deltaB - deltaA;
    })[0];
}

function findPeakHolidaySlot(timeSlots) {
    const totals = {};
    HOLIDAY_SLOTS.forEach(slot => {
        totals[slot] = 0;
    });

    (timeSlots || []).forEach(row => {
        if (totals[row.time_slot] !== undefined) {
            totals[row.time_slot] += Number(row.tickets || 0);
        }
    });

    let bestSlot = null;
    let bestValue = 0;
    HOLIDAY_SLOTS.forEach(slot => {
        if (totals[slot] > bestValue) {
            bestValue = totals[slot];
            bestSlot = slot;
        }
    });

    return bestSlot;
}

function updateHolidayLineChart(dailyTrend) {
    if (typeof Chart === "undefined") return;
    const dataMap = new Map();
    (dailyTrend || []).forEach(row => {
        dataMap.set(Number(row.day_offset), Number(row.total_tickets || 0));
    });

    const labels = HOLIDAY_DAY_OFFSETS.map(offset => {
        if (offset === 0) return "Holiday";
        return offset < 0 ? `D${offset}` : `D+${offset}`;
    });

    const values = HOLIDAY_DAY_OFFSETS.map(offset => dataMap.get(offset) || 0);

    if (!holidayLineChart) {
        holidayLineChart = new Chart(document.getElementById("holidayLineChart"), {
            type: "line",
            data: {
                labels,
                datasets: [
                    {
                        label: "Tickets sold",
                        data: values,
                        borderColor: "#0f766e",
                        backgroundColor: "rgba(15, 118, 110, 0.2)",
                        tension: 0.35,
                        fill: true,
                        pointRadius: 3
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false }
                },
                scales: {
                    y: { beginAtZero: true }
                }
            }
        });
        return;
    }

    holidayLineChart.data.labels = labels;
    holidayLineChart.data.datasets[0].data = values;
    holidayLineChart.update("none");
}

function updateHolidayBarChart(trends) {
    if (typeof Chart === "undefined") return;

    const routeTotals = buildRouteTotals(trends)
        .sort((a, b) => b.totals.HOLIDAY - a.totals.HOLIDAY)
        .slice(0, 8);

    const labels = routeTotals.map(route => route.routeName);
    const preData = routeTotals.map(route => route.totals.PRE_HOLIDAY);
    const holidayData = routeTotals.map(route => route.totals.HOLIDAY);

    if (!holidayBarChart) {
        holidayBarChart = new Chart(document.getElementById("holidayBarChart"), {
            type: "bar",
            data: {
                labels,
                datasets: [
                    {
                        label: "Pre-holiday",
                        data: preData,
                        backgroundColor: "rgba(29, 78, 216, 0.7)"
                    },
                    {
                        label: "Holiday",
                        data: holidayData,
                        backgroundColor: "rgba(249, 115, 22, 0.75)"
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: "y",
                plugins: {
                    legend: { position: "bottom" }
                },
                scales: {
                    x: { beginAtZero: true }
                }
            }
        });
        return;
    }

    holidayBarChart.data.labels = labels;
    holidayBarChart.data.datasets[0].data = preData;
    holidayBarChart.data.datasets[1].data = holidayData;
    holidayBarChart.update("none");
}

function updateHolidayHeatmap(timeSlots) {
    const heatmap = document.getElementById("holidayHeatmap");
    if (!heatmap) return;

    if (!timeSlots || !timeSlots.length) {
        heatmap.innerHTML = '<div class="empty-state">No holiday time slot data.</div>';
        return;
    }

    const routeMap = new Map();
    let maxValue = 0;

    timeSlots.forEach(row => {
        const routeName = row.route_name || `Route ${row.route_id}`;
        if (!routeMap.has(routeName)) {
            routeMap.set(routeName, { routeName, slots: {}, total: 0 });
        }

        const entry = routeMap.get(routeName);
        if (HOLIDAY_SLOTS.includes(row.time_slot)) {
            const value = Number(row.tickets || 0);
            entry.slots[row.time_slot] = value;
            entry.total += value;
            if (value > maxValue) maxValue = value;
        }
    });

    const routes = Array.from(routeMap.values())
        .sort((a, b) => b.total - a.total)
        .slice(0, 12);

    heatmap.innerHTML = "";
    heatmap.style.gridTemplateColumns = `minmax(160px, 1.4fr) repeat(${HOLIDAY_SLOTS.length}, minmax(80px, 1fr))`;

    heatmap.appendChild(buildHeatCell("Route", "heat-header"));
    HOLIDAY_SLOTS.forEach(slot => {
        heatmap.appendChild(buildHeatCell(HOLIDAY_SLOT_META[slot].label, "heat-header"));
    });

    routes.forEach(route => {
        heatmap.appendChild(buildHeatCell(route.routeName, "heat-route"));
        HOLIDAY_SLOTS.forEach(slot => {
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

function updateHolidayInsights(trends, timeSlots, dailyTrend) {
    const routeTotals = buildRouteTotals(trends);
    const groupedInsights = {
        "Demand shifts": [],
        "Time slot pattern": [],
        "Post-holiday signals": [],
        "Timing": []
    };

    const preLeader = routeTotals
        .map(route => ({ route, delta: route.totals.PRE_HOLIDAY - route.totals.HOLIDAY }))
        .filter(item => item.delta > 0)
        .sort((a, b) => b.delta - a.delta)[0];

    if (preLeader) {
        groupedInsights["Demand shifts"].push({
            text: `${preLeader.route.routeName} shows early pre-holiday rush.`
        });
    }

    const holidaySpike = routeTotals
        .map(route => ({ route, delta: route.totals.HOLIDAY - route.totals.PRE_HOLIDAY }))
        .filter(item => item.delta > 0)
        .sort((a, b) => b.delta - a.delta)[0];

    if (holidaySpike) {
        groupedInsights["Demand shifts"].push({
            text: `${holidaySpike.route.routeName} spikes on holiday day.`
        });
    }

    const peakSlot = findPeakHolidaySlot(timeSlots);
    if (peakSlot) {
        groupedInsights["Time slot pattern"].push({
            text: `Peak bookings occur around ${HOLIDAY_SLOT_META[peakSlot].sample}.`
        });
    }

    const totals = routeTotals.reduce(
        (acc, route) => {
            acc.pre += route.totals.PRE_HOLIDAY;
            acc.holiday += route.totals.HOLIDAY;
            acc.post += route.totals.POST_HOLIDAY;
            return acc;
        },
        { pre: 0, holiday: 0, post: 0 }
    );

    if (totals.holiday > 0 && totals.post < totals.holiday * 0.4) {
        groupedInsights["Post-holiday signals"].push({
            text: "Demand cools quickly after the holiday window."
        });
    }

    const dailyPeak = (dailyTrend || []).reduce((best, row) => {
        const value = Number(row.total_tickets || 0);
        if (value > best.total_tickets) {
            return { day_offset: Number(row.day_offset || 0), total_tickets: value };
        }
        return best;
    }, { day_offset: 0, total_tickets: 0 });

    if (dailyPeak.total_tickets > 0 && dailyPeak.day_offset < 0) {
        groupedInsights["Timing"].push({
            text: `The strongest surge lands ${Math.abs(dailyPeak.day_offset)} day(s) before the holiday.`
        });
    }

    let groups = buildGroupedPanelData(groupedInsights);
    if (!groups.length) {
        groups = [
            {
                title: "Highlights",
                items: [{ text: "Holiday demand is steady across routes." }]
            }
        ];
    }

    setHolidayGroupedPanelList("holidayInsightsList", groups, "Holiday demand is steady across routes.");
}

function formatHolidayRecommendation(row, includeRoute = true) {
    const label = row.route_name || `Route ${row.route_id}`;
    const busChange = Number(row.bus_change || 0);
    const action = row.recommendation || "Monitor demand";

    if (action === "Monitor demand" || busChange <= 0) {
        return includeRoute ? `Monitor demand for ${label}.` : "Monitor demand";
    }

    const busLabel = busChange === 1 ? "bus" : "buses";

    if (action === "Add buses before holiday") {
        return includeRoute
            ? `Add ${busChange} ${busLabel} before holiday for ${label}.`
            : `Add ${busChange} ${busLabel} before holiday`;
    }

    if (action === "Add buses on holiday") {
        return includeRoute
            ? `Add ${busChange} ${busLabel} on holiday for ${label}.`
            : `Add ${busChange} ${busLabel} on holiday`;
    }

    return includeRoute ? `${action} for ${label}.` : action;
}

function updateHolidayRecommendations(recommendations) {
    const actionOrder = [
        "Add buses before holiday",
        "Add buses on holiday",
        "Monitor demand"
    ];

    const grouped = {};
    actionOrder.forEach(action => {
        grouped[action] = [];
    });

    (recommendations || []).slice(0, 6).forEach(row => {
        const action = row.recommendation || "Monitor demand";
        const busChange = Number(row.bus_change || 0);
        const groupKey = busChange > 0 ? action : "Monitor demand";
        if (!grouped[groupKey]) {
            grouped[groupKey] = [];
        }
        grouped[groupKey].push({
            text: formatHolidayRecommendation(row, true)
        });
    });

    const groups = buildGroupedPanelData(grouped);
    setHolidayGroupedPanelList(
        "holidayRecommendationsList",
        groups,
        "No recommendations available yet."
    );
}

function updateHolidayAlerts(rushLevels) {
    const grouped = {
        "Pre-holiday": [],
        "Holiday": [],
        "Post-holiday": []
    };

    (rushLevels || [])
        .filter(row => row.rush_level === "HIGH")
        .slice(0, 9)
        .forEach(row => {
            const label = row.route_name || `Route ${row.route_id}`;
            const period = HOLIDAY_PERIOD_LABELS[row.period_type] || row.period_type;
            const groupKey = grouped[period] ? period : "Holiday";
            grouped[groupKey].push({
                text: `High demand detected for ${label} (${period}).`,
                tone: "alert-high"
            });
        });

    const groups = buildGroupedPanelData(grouped);
    if (!groups.length) {
        setHolidayPanelList("holidayAlertsList", [
            { text: "No high rush alerts for this holiday.", tone: "alert-low" }
        ]);
        return;
    }

    setHolidayGroupedPanelList("holidayAlertsList", groups);
}

function setHolidayPanelList(targetId, items, isLoading = false, emptyText) {
    const target = document.getElementById(targetId);
    if (!target) return;

    if (isLoading) {
        target.innerHTML = items
            .map(item => `<div class="panel-item loading">${item.text}</div>`)
            .join("");
        return;
    }

    if (!items || !items.length) {
        target.innerHTML = `<div class="empty-state">${emptyText || "No data available."}</div>`;
        return;
    }

    target.innerHTML = items
        .map(item => {
            const tone = item.tone ? ` ${item.tone}` : "";
            return `<div class="panel-item${tone}">${item.text}</div>`;
        })
        .join("");
}

function setHolidayGroupedPanelList(targetId, groups, emptyText) {
    const target = document.getElementById(targetId);
    if (!target) return;

    if (!groups || !groups.length) {
        target.innerHTML = `<div class="empty-state">${emptyText || "No data available."}</div>`;
        return;
    }

    target.innerHTML = groups
        .map(group => {
            const itemsHtml = (group.items || [])
                .map(item => {
                    const tone = item.tone ? ` ${item.tone}` : "";
                    return `<div class="panel-item${tone}">${item.text}</div>`;
                })
                .join("");

            if (!itemsHtml) return "";

            return `
                <div class="panel-group">
                    <div class="panel-group-title">${group.title}</div>
                    <div class="panel-group-list">${itemsHtml}</div>
                </div>
            `;
        })
        .join("");
}

function buildGroupedPanelData(groupMap) {
    return Object.entries(groupMap)
        .filter(([, items]) => items && items.length)
        .map(([title, items]) => ({ title, items }));
}

