const express = require("express");
const mysql = require("mysql2");
const cors = require("cors");
const https = require("https");

require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const GEMINI_MODEL = (process.env.GEMINI_MODEL || "").trim();
const GEMINI_API_VERSION = (process.env.GEMINI_API_VERSION || "v1beta").trim();
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const TIME_SLOTS = ["4-7 AM", "7-11 AM", "11-3 PM", "3-6 PM", "6-12 PM"];
const HOLIDAY_TIME_SLOTS = [
    "PEAK_MORNING",
    "MORNING",
    "AFTERNOON",
    "EVENING_PEAK",
    "NIGHT",
    "LATE_NIGHT"
];
const HOLIDAY_PERIOD_CASE = `
    CASE
        WHEN DATEDIFF(rts.sale_date, h.holiday_date) = 0 THEN 'HOLIDAY'
        WHEN DATEDIFF(rts.sale_date, h.holiday_date) BETWEEN -7 AND -1 THEN 'PRE_HOLIDAY'
        WHEN DATEDIFF(rts.sale_date, h.holiday_date) BETWEEN 1 AND 2 THEN 'POST_HOLIDAY'
        ELSE 'NORMAL'
    END
`;
const HOLIDAY_TIME_SLOT_CASE = `
    CASE
        WHEN rts.booking_time IS NOT NULL THEN
            CASE
                WHEN HOUR(rts.booking_time) BETWEEN 4 AND 7 THEN 'PEAK_MORNING'
                WHEN HOUR(rts.booking_time) BETWEEN 8 AND 11 THEN 'MORNING'
                WHEN HOUR(rts.booking_time) BETWEEN 12 AND 15 THEN 'AFTERNOON'
                WHEN HOUR(rts.booking_time) BETWEEN 16 AND 19 THEN 'EVENING_PEAK'
                WHEN HOUR(rts.booking_time) BETWEEN 20 AND 23 THEN 'NIGHT'
                ELSE 'LATE_NIGHT'
            END
        ELSE
            CASE
                WHEN rts.time_slot IN ('4-7 AM', '4-7') THEN 'PEAK_MORNING'
                WHEN rts.time_slot IN ('7-11 AM', '7-11') THEN 'MORNING'
                WHEN rts.time_slot IN ('11-3 PM', '11-3') THEN 'AFTERNOON'
                WHEN rts.time_slot IN ('3-6 PM', '3-6') THEN 'EVENING_PEAK'
                WHEN rts.time_slot IN ('6-12 PM', '6-12') THEN 'NIGHT'
                WHEN rts.time_slot IN ('0-3 AM', '0-3') THEN 'LATE_NIGHT'
                ELSE 'UNKNOWN'
            END
    END
`;
const MAX_CHAT_HISTORY = 8;
const MAX_CHAT_MESSAGE_LENGTH = 1000;

let cachedGeminiModel = null;
let cachedGeminiModelAt = 0;

/* ===============================
   DATABASE CONNECTION
================================= */
const db = mysql.createConnection({
    host: "localhost",
    user: "root",
    password: "Skzoro@001",
    database: "bus"
});

db.connect(err => {
    if (err) {
        console.error("Database connection failed:", err);
        return;
    }
    console.log("MySQL Connected...");
});

/* ===============================
   CHAT HELPERS
================================= */
function queryAsync(query, params = []) {
    return new Promise((resolve, reject) => {
        db.query(query, params, (err, results) => {
            if (err) return reject(err);
            resolve(results);
        });
    });
}

function parseHolidayId(value) {
    if (value === undefined || value === null || value === "") return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return parsed;
}

function normalizeTimeSlotTotals(rows) {
    const totals = {};
    TIME_SLOTS.forEach(slot => {
        totals[slot] = 0;
    });

    rows.forEach(row => {
        if (row.time_slot && Object.prototype.hasOwnProperty.call(totals, row.time_slot)) {
            totals[row.time_slot] = Number(row.totalTickets || 0);
        }
    });

    return totals;
}

async function getDataSnapshot() {
    const summaryQuery = `
        SELECT 
            COUNT(DISTINCT r.route_id) AS totalRoutes,
            SUM(r.num_buses) AS totalBuses
        FROM routes r
    `;

    const ticketsQuery = `SELECT SUM(tickets_sold) AS totalTickets FROM route_ticket_sales`;

    const dateRangeQuery = `
        SELECT 
            DATE_FORMAT(MIN(sale_date), '%Y-%m-%d') AS minDate,
            DATE_FORMAT(MAX(sale_date), '%Y-%m-%d') AS maxDate
        FROM route_ticket_sales
    `;

    const latestDateQuery = `SELECT DATE_FORMAT(MAX(sale_date), '%Y-%m-%d') AS latestDate FROM route_ticket_sales`;

    const timeSlotOrder = "FIELD(time_slot, '4-7 AM','7-11 AM','11-3 PM','3-6 PM','6-12 PM')";
    const timeSlotQuery = `
        SELECT time_slot, SUM(tickets_sold) AS totalTickets
        FROM route_ticket_sales
        WHERE DATE(sale_date) = ?
        GROUP BY time_slot
        ORDER BY ${timeSlotOrder}
    `;

    const topRoutesQuery = `
        SELECT 
            r.route_id,
            CONCAT(r.source, ' -> ', r.destination) AS route_name,
            r.bus_capacity,
            r.num_buses,
            SUM(rt.tickets_sold) AS totalTickets
        FROM routes r
        LEFT JOIN route_ticket_sales rt ON r.route_id = rt.route_id
        GROUP BY r.route_id
        ORDER BY totalTickets DESC
        LIMIT 10
    `;

    const routeLoadQuery = `
        SELECT 
            r.route_id,
            CONCAT(r.source, ' -> ', r.destination) AS route_name,
            r.bus_capacity,
            r.num_buses,
            SUM(rt.tickets_sold) AS totalTickets
        FROM routes r
        LEFT JOIN route_ticket_sales rt 
            ON r.route_id = rt.route_id AND DATE(rt.sale_date) = ?
        GROUP BY r.route_id
        ORDER BY totalTickets DESC
        LIMIT 10
    `;

    const [summary] = await queryAsync(summaryQuery);
    const [tickets] = await queryAsync(ticketsQuery);
    const [dateRange] = await queryAsync(dateRangeQuery);
    const [latest] = await queryAsync(latestDateQuery);
    const latestDate = latest && latest.latestDate ? latest.latestDate : null;

    const timeSlotRows = latestDate ? await queryAsync(timeSlotQuery, [latestDate]) : [];
    const topRoutes = await queryAsync(topRoutesQuery);
    const routeLoads = latestDate ? await queryAsync(routeLoadQuery, [latestDate]) : [];

    const normalizedTopRoutes = topRoutes.map(row => {
        const capacity = Number(row.bus_capacity || 0) * Number(row.num_buses || 0);
        return {
            routeId: row.route_id,
            routeName: row.route_name,
            totalTickets: Number(row.totalTickets || 0),
            busCapacity: Number(row.bus_capacity || 0),
            numBuses: Number(row.num_buses || 0),
            totalCapacity: capacity
        };
    });

    const normalizedRouteLoads = routeLoads.map(row => {
        const capacity = Number(row.bus_capacity || 0) * Number(row.num_buses || 0);
        const tickets = Number(row.totalTickets || 0);
        const loadPct = capacity ? (tickets / capacity) * 100 : 0;
        return {
            routeId: row.route_id,
            routeName: row.route_name,
            tickets,
            totalCapacity: capacity,
            loadPct: Number(loadPct.toFixed(1))
        };
    });

    return {
        summary: {
            totalRoutes: Number(summary?.totalRoutes || 0),
            totalBuses: Number(summary?.totalBuses || 0),
            totalTickets: Number(tickets?.totalTickets || 0)
        },
        dateRange: {
            minDate: dateRange?.minDate || null,
            maxDate: dateRange?.maxDate || null
        },
        latestDate,
        timeSlotTotalsLatest: normalizeTimeSlotTotals(timeSlotRows),
        topRoutes: normalizedTopRoutes,
        routeLoadLatest: normalizedRouteLoads
    };
}

function formatHistory(history) {
    return history
        .filter(item => item && typeof item.text === "string")
        .slice(-MAX_CHAT_HISTORY)
        .map(item => `${item.role === "assistant" ? "Assistant" : "User"}: ${item.text}`)
        .join("\n");
}

function buildChatPrompt(snapshot, history, message) {
    const rules = [
        "You are a bus analytics assistant for a government bus network.",
        "Only use facts that appear in the Data Snapshot.",
        "If the question is outside the data, say: 'I do not have that data in the current snapshot.'",
        "Do not invent routes, dates, or numbers.",
        "Keep answers concise and focused on bus analysis."
    ].join("\n");

    const historyText = formatHistory(history || []);
    const snapshotText = JSON.stringify(snapshot);

    return `${rules}\n\nData Snapshot:\n${snapshotText}\n\nConversation:\n${historyText || "None"}\n\nUser question:\n${message}\n\nAnswer:`;
}

function postJson(url, payload) {
    return new Promise((resolve, reject) => {
        const target = new URL(url);
        const req = https.request(
            {
                method: "POST",
                hostname: target.hostname,
                path: `${target.pathname}${target.search}`,
                headers: {
                    "Content-Type": "application/json"
                }
            },
            res => {
                let data = "";
                res.on("data", chunk => {
                    data += chunk;
                });
                res.on("end", () => {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        const error = new Error("Gemini API request failed.");
                        error.statusCode = res.statusCode;
                        error.details = data;
                        error.isGemini = true;
                        return reject(error);
                    }
                    resolve(data);
                });
            }
        );

        req.on("error", reject);
        req.write(JSON.stringify(payload));
        req.end();
    });
}

function getJson(url) {
    return new Promise((resolve, reject) => {
        const target = new URL(url);
        const req = https.request(
            {
                method: "GET",
                hostname: target.hostname,
                path: `${target.pathname}${target.search}`
            },
            res => {
                let data = "";
                res.on("data", chunk => {
                    data += chunk;
                });
                res.on("end", () => {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        const error = new Error("Gemini API request failed.");
                        error.statusCode = res.statusCode;
                        error.details = data;
                        error.isGemini = true;
                        return reject(error);
                    }
                    resolve(data);
                });
            }
        );

        req.on("error", reject);
        req.end();
    });
}

function parseGeminiErrorDetails(details) {
    if (!details || typeof details !== "string") return null;
    try {
        const parsed = JSON.parse(details);
        const message = parsed?.error?.message;
        if (message) return message;
    } catch (err) {
        return null;
    }
    return null;
}

function normalizeModelName(name) {
    if (!name) return "";
    return name.replace(/^models\//, "");
}

function pickGeminiModel(modelNames) {
    const preferred = [
        "gemini-1.5-flash-latest",
        "gemini-1.5-flash",
        "gemini-1.5-pro-latest",
        "gemini-1.5-pro",
        "gemini-1.0-pro",
        "gemini-pro"
    ];

    const match = preferred.find(name => modelNames.includes(name));
    return match || modelNames[0] || null;
}

async function listGeminiModels() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        const err = new Error("GEMINI_API_KEY is not set on the server.");
        err.statusCode = 500;
        throw err;
    }

    const url = `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models?key=${apiKey}`;
    const responseText = await getJson(url);
    const response = JSON.parse(responseText);
    return Array.isArray(response?.models) ? response.models : [];
}

async function resolveGeminiModel(forceAuto = false) {
    if (!forceAuto && GEMINI_MODEL) {
        return GEMINI_MODEL;
    }

    const now = Date.now();
    if (cachedGeminiModel && now - cachedGeminiModelAt < MODEL_CACHE_TTL_MS) {
        return cachedGeminiModel;
    }

    const models = await listGeminiModels();
    const modelNames = models
        .filter(model => Array.isArray(model.supportedGenerationMethods)
            && model.supportedGenerationMethods.includes("generateContent"))
        .map(model => normalizeModelName(model.name))
        .filter(Boolean);

    const selected = pickGeminiModel(modelNames);
    if (!selected) {
        const err = new Error("No Gemini models available for generateContent.");
        err.statusCode = 500;
        err.isGemini = true;
        throw err;
    }

    cachedGeminiModel = selected;
    cachedGeminiModelAt = now;
    return selected;
}

function shouldRetryWithAutoModel(err) {
    if (!err || !err.isGemini) return false;
    if (err.statusCode === 404) return true;
    const detailMessage = parseGeminiErrorDetails(err.details) || "";
    return /not found|not supported|unsupported/i.test(detailMessage);
}

function getGeminiClientMessage(err) {
    if (!err || !err.isGemini) return err && err.message ? err.message : "Chat failed.";

    const detailMessage = parseGeminiErrorDetails(err.details);
    if (detailMessage) {
        return detailMessage;
    }

    if (err.statusCode === 401 || err.statusCode === 403) {
        return "Gemini API key is missing or not authorized.";
    }

    if (err.statusCode === 429) {
        return "Gemini API rate limit reached. Please try again later.";
    }

    if (err.statusCode >= 500) {
        return "Gemini service is unavailable right now.";
    }

    return "Gemini API request failed.";
}

async function callGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        const err = new Error("GEMINI_API_KEY is not set on the server.");
        err.statusCode = 500;
        throw err;
    }

    const model = await resolveGeminiModel();
    const url = `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models/${model}:generateContent?key=${apiKey}`;
    const payload = {
        contents: [
            {
                role: "user",
                parts: [{ text: prompt }]
            }
        ],
        generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 512
        }
    };

    try {
        const responseText = await postJson(url, payload);
        const response = JSON.parse(responseText);
        const reply = response?.candidates?.[0]?.content?.parts
            ?.map(part => part.text)
            .join("")
            .trim();

        if (!reply) {
            const err = new Error("No response text returned from Gemini.");
            err.statusCode = 502;
            throw err;
        }

        return reply;
    } catch (err) {
        if (GEMINI_MODEL && shouldRetryWithAutoModel(err)) {
            const fallbackModel = await resolveGeminiModel(true);
            if (fallbackModel && fallbackModel !== model) {
                const fallbackUrl = `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models/${fallbackModel}:generateContent?key=${apiKey}`;
                const responseText = await postJson(fallbackUrl, payload);
                const response = JSON.parse(responseText);
                const reply = response?.candidates?.[0]?.content?.parts
                    ?.map(part => part.text)
                    .join("")
                    .trim();

                if (!reply) {
                    const retryErr = new Error("No response text returned from Gemini.");
                    retryErr.statusCode = 502;
                    throw retryErr;
                }

                return reply;
            }
        }

        throw err;
    }
}

/* ===============================
   1️⃣ SUMMARY API
================================= */
app.get("/api/summary", (req, res) => {

    const query = `
        SELECT 
            COUNT(DISTINCT r.route_id) AS totalRoutes,
            SUM(r.num_buses) AS totalBuses
        FROM routes r
    `;

    db.query(query, (err, results) => {
        if (err) return res.status(500).json(err);

        const data = results[0];

        const ticketsQuery = `SELECT SUM(tickets_sold) AS totalTickets FROM route_ticket_sales`;

        db.query(ticketsQuery, (err2, ticketResult) => {
            if (err2) return res.status(500).json(err2);

            res.json({
                totalRoutes: data.totalRoutes || 0,
                totalBuses: data.totalBuses || 0,
                totalTickets: ticketResult[0].totalTickets || 0
            });
        });
    });
});

/* ===============================
   2️⃣ ROUTE ANALYSIS
================================= */
app.get("/api/route-analysis", (req, res) => {

    const query = `
        SELECT 
            r.route_id,
            CONCAT(r.source, ' → ', r.destination) AS route_name,
            r.bus_capacity,
            r.num_buses
        FROM routes r
    `;

    db.query(query, (err, results) => {
        if (err) return res.status(500).json(err);

        const analyzed = results.map(row => {
            return {
                route: row.route_name,
                busCapacity: row.bus_capacity,
                numBuses: row.num_buses,
                totalCapacity: row.bus_capacity * row.num_buses
            };
        });

        res.json(analyzed);
    });
});

/* ===============================
   3️⃣ WEEKLY TREND
================================= */
app.get("/api/daily-trend", (req, res) => {

    const query = `
        SELECT 
            YEAR(sale_date) AS year,
            MONTH(sale_date) AS month,
            CEIL(DAYOFMONTH(sale_date) / 7) AS week_of_month,
            SUM(tickets_sold) AS weeklyTotal
        FROM route_ticket_sales
        GROUP BY YEAR(sale_date), MONTH(sale_date), week_of_month
        ORDER BY year, month, week_of_month
    `;

    db.query(query, (err, results) => {
        if (err) return res.status(500).json(err);

        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

        const formattedResults = results.map(row => ({
            week_label: `${monthNames[row.month - 1]} W${row.week_of_month}`,
            weeklyTotal: row.weeklyTotal
        }));

        res.json(formattedResults);
    });
});

/* ===============================
   4️⃣ ROUTE POPULARITY
================================= */
app.get("/api/route-popularity", (req, res) => {
    const query = `
        SELECT 
            CONCAT(r.source, ' → ', r.destination) AS route_name,
            SUM(rt.tickets_sold) AS totalTickets
        FROM routes r
        LEFT JOIN route_ticket_sales rt 
            ON r.route_id = rt.route_id
        GROUP BY r.route_id
        ORDER BY totalTickets DESC
        LIMIT 5
    `;

    db.query(query, (err, results) => {
        if (err) return res.status(500).json(err);
        res.json(results);
    });
});

/* ===============================
   HOLIDAY RUSH ANALYSIS
================================= */
app.get("/api/holidays", (req, res) => {
    const query = `
        SELECT holiday_id, holiday_name, DATE_FORMAT(holiday_date, '%Y-%m-%d') AS holiday_date
        FROM holidays
        ORDER BY holiday_date DESC
    `;

    db.query(query, (err, results) => {
        if (err) {
            console.error("Holiday list error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results || []);
    });
});

app.get("/api/holiday-trends", (req, res) => {
    const holidayId = parseHolidayId(req.query.holidayId);
    if (req.query.holidayId && holidayId === null) {
        return res.status(400).json({ error: "Invalid holidayId" });
    }

    const holidayFilter = holidayId ? "h.holiday_id = ?" : "1=1";
    const params = holidayId ? [holidayId] : [];

    const query = `
        SELECT
            daily.route_id,
            daily.route_name,
            daily.holiday_id,
            daily.holiday_name,
            daily.holiday_date,
            daily.period_type,
            SUM(daily.daily_tickets) AS total_tickets,
            AVG(daily.daily_tickets) AS avg_tickets
        FROM (
            SELECT
                rts.route_id,
                CONCAT(r.source, ' → ', r.destination) AS route_name,
                h.holiday_id,
                h.holiday_name,
                DATE_FORMAT(h.holiday_date, '%Y-%m-%d') AS holiday_date,
                ${HOLIDAY_PERIOD_CASE} AS period_type,
                DATE(rts.sale_date) AS sale_date,
                SUM(rts.tickets_sold) AS daily_tickets
            FROM route_ticket_sales rts
            JOIN holidays h
                ON rts.sale_date BETWEEN DATE_SUB(h.holiday_date, INTERVAL 7 DAY)
                AND DATE_ADD(h.holiday_date, INTERVAL 2 DAY)
            JOIN routes r ON r.route_id = rts.route_id
            WHERE ${holidayFilter}
            GROUP BY rts.route_id, h.holiday_id, h.holiday_name, h.holiday_date, period_type, sale_date
        ) daily
        WHERE daily.period_type <> 'NORMAL'
        GROUP BY daily.route_id, daily.route_name, daily.holiday_id, daily.holiday_name, daily.holiday_date, daily.period_type
        ORDER BY daily.holiday_date DESC, daily.route_id
    `;

    db.query(query, params, (err, results) => {
        if (err) {
            console.error("Holiday trends error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results || []);
    });
});

app.get("/api/holiday-daily-trend", (req, res) => {
    const holidayId = parseHolidayId(req.query.holidayId);
    if (!holidayId) {
        return res.status(400).json({ error: "holidayId is required" });
    }

    const query = `
        SELECT
            DATEDIFF(rts.sale_date, h.holiday_date) AS day_offset,
            SUM(rts.tickets_sold) AS total_tickets
        FROM route_ticket_sales rts
        JOIN holidays h
            ON rts.sale_date BETWEEN DATE_SUB(h.holiday_date, INTERVAL 7 DAY)
            AND DATE_ADD(h.holiday_date, INTERVAL 2 DAY)
        WHERE h.holiday_id = ?
        GROUP BY day_offset
        ORDER BY day_offset
    `;

    db.query(query, [holidayId], (err, results) => {
        if (err) {
            console.error("Holiday daily trend error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results || []);
    });
});

app.get("/api/holiday-timeslots", (req, res) => {
    const holidayId = parseHolidayId(req.query.holidayId);
    if (req.query.holidayId && holidayId === null) {
        return res.status(400).json({ error: "Invalid holidayId" });
    }

    const holidayFilter = holidayId ? "h.holiday_id = ?" : "1=1";
    const params = holidayId ? [holidayId] : [];

    const query = `
        SELECT
            base.route_id,
            base.route_name,
            base.time_slot,
            SUM(base.tickets_sold) AS tickets
        FROM (
            SELECT
                rts.route_id,
                CONCAT(r.source, ' → ', r.destination) AS route_name,
                ${HOLIDAY_TIME_SLOT_CASE} AS time_slot,
                rts.tickets_sold
            FROM route_ticket_sales rts
            JOIN holidays h
                ON rts.sale_date BETWEEN DATE_SUB(h.holiday_date, INTERVAL 7 DAY)
                AND DATE_ADD(h.holiday_date, INTERVAL 2 DAY)
            JOIN routes r ON r.route_id = rts.route_id
            WHERE ${holidayFilter}
        ) base
        WHERE base.time_slot <> 'UNKNOWN'
        GROUP BY base.route_id, base.route_name, base.time_slot
        ORDER BY base.route_id
    `;

    db.query(query, params, (err, results) => {
        if (err) {
            console.error("Holiday time slots error:", err);
            return res.status(500).json({ error: err.message });
        }

        const normalized = (results || []).filter(row => HOLIDAY_TIME_SLOTS.includes(row.time_slot));
        res.json(normalized);
    });
});

app.get("/api/rush-level", (req, res) => {
    const holidayId = parseHolidayId(req.query.holidayId);
    if (req.query.holidayId && holidayId === null) {
        return res.status(400).json({ error: "Invalid holidayId" });
    }

    const holidayFilter = holidayId ? "h.holiday_id = ?" : "1=1";
    const params = holidayId ? [holidayId] : [];

    const query = `
        SELECT
            daily.route_id,
            daily.route_name,
            daily.holiday_id,
            daily.holiday_name,
            daily.holiday_date,
            daily.period_type,
            SUM(daily.daily_tickets) AS total_tickets,
            CASE
                WHEN SUM(daily.daily_tickets) > 400 THEN 'HIGH'
                WHEN SUM(daily.daily_tickets) >= 200 THEN 'MEDIUM'
                ELSE 'LOW'
            END AS rush_level
        FROM (
            SELECT
                rts.route_id,
                CONCAT(r.source, ' → ', r.destination) AS route_name,
                h.holiday_id,
                h.holiday_name,
                DATE_FORMAT(h.holiday_date, '%Y-%m-%d') AS holiday_date,
                ${HOLIDAY_PERIOD_CASE} AS period_type,
                DATE(rts.sale_date) AS sale_date,
                SUM(rts.tickets_sold) AS daily_tickets
            FROM route_ticket_sales rts
            JOIN holidays h
                ON rts.sale_date BETWEEN DATE_SUB(h.holiday_date, INTERVAL 7 DAY)
                AND DATE_ADD(h.holiday_date, INTERVAL 2 DAY)
            JOIN routes r ON r.route_id = rts.route_id
            WHERE ${holidayFilter}
            GROUP BY rts.route_id, h.holiday_id, h.holiday_name, h.holiday_date, period_type, sale_date
        ) daily
        WHERE daily.period_type <> 'NORMAL'
        GROUP BY daily.route_id, daily.route_name, daily.holiday_id, daily.holiday_name, daily.holiday_date, daily.period_type
        ORDER BY daily.holiday_date DESC, daily.route_id
    `;

    db.query(query, params, (err, results) => {
        if (err) {
            console.error("Rush level error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results || []);
    });
});

app.get("/api/recommendations", (req, res) => {
    const holidayId = parseHolidayId(req.query.holidayId);
    if (req.query.holidayId && holidayId === null) {
        return res.status(400).json({ error: "Invalid holidayId" });
    }

    const holidayFilter = holidayId ? "h.holiday_id = ?" : "1=1";
    const params = holidayId ? [holidayId] : [];

    const query = `
        SELECT
            daily.route_id,
            daily.route_name,
            daily.holiday_id,
            daily.holiday_name,
            daily.holiday_date,
            MAX(daily.bus_capacity) AS bus_capacity,
            MAX(daily.num_buses) AS num_buses,
            SUM(CASE WHEN daily.period_type = 'PRE_HOLIDAY' THEN daily.daily_tickets ELSE 0 END) AS pre_total,
            SUM(CASE WHEN daily.period_type = 'HOLIDAY' THEN daily.daily_tickets ELSE 0 END) AS holiday_total,
            SUM(CASE WHEN daily.period_type = 'PRE_HOLIDAY' THEN 1 ELSE 0 END) AS pre_days,
            SUM(CASE WHEN daily.period_type = 'HOLIDAY' THEN 1 ELSE 0 END) AS holiday_days
        FROM (
            SELECT
                rts.route_id,
                CONCAT(r.source, ' → ', r.destination) AS route_name,
                r.bus_capacity,
                r.num_buses,
                h.holiday_id,
                h.holiday_name,
                DATE_FORMAT(h.holiday_date, '%Y-%m-%d') AS holiday_date,
                ${HOLIDAY_PERIOD_CASE} AS period_type,
                DATE(rts.sale_date) AS sale_date,
                SUM(rts.tickets_sold) AS daily_tickets
            FROM route_ticket_sales rts
            JOIN holidays h
                ON rts.sale_date BETWEEN DATE_SUB(h.holiday_date, INTERVAL 7 DAY)
                AND DATE_ADD(h.holiday_date, INTERVAL 2 DAY)
            JOIN routes r ON r.route_id = rts.route_id
            WHERE ${holidayFilter}
            GROUP BY rts.route_id, h.holiday_id, h.holiday_name, h.holiday_date, period_type, sale_date
        ) daily
        GROUP BY daily.route_id, daily.route_name, daily.holiday_id, daily.holiday_name, daily.holiday_date
        ORDER BY daily.holiday_date DESC, daily.route_id
    `;

    db.query(query, params, (err, results) => {
        if (err) {
            console.error("Holiday recommendations error:", err);
            return res.status(500).json({ error: err.message });
        }

        const recommendations = (results || []).map(row => {
            const preTotal = Number(row.pre_total || 0);
            const holidayTotal = Number(row.holiday_total || 0);
            const preDays = Number(row.pre_days || 0);
            const holidayDays = Number(row.holiday_days || 0);
            const busCapacity = Number(row.bus_capacity || 0);
            const currentBuses = Number(row.num_buses || 0);
            const preAvgDaily = preDays ? preTotal / preDays : 0;
            const holidayAvgDaily = holidayDays ? holidayTotal / holidayDays : 0;
            let action = "Monitor demand";
            let deltaDaily = 0;

            if (preAvgDaily > holidayAvgDaily) {
                action = "Add buses before holiday";
                deltaDaily = preAvgDaily - holidayAvgDaily;
            } else if (holidayAvgDaily > preAvgDaily) {
                action = "Add buses on holiday";
                deltaDaily = holidayAvgDaily - preAvgDaily;
            }

            let busChange = 0;
            if (busCapacity > 0 && deltaDaily > 0) {
                busChange = Math.ceil(deltaDaily / busCapacity);
            }

            return {
                route_id: row.route_id,
                route_name: row.route_name,
                holiday_id: row.holiday_id,
                holiday_name: row.holiday_name,
                holiday_date: row.holiday_date,
                pre_total: preTotal,
                holiday_total: holidayTotal,
                pre_avg_daily: Math.round(preAvgDaily),
                holiday_avg_daily: Math.round(holidayAvgDaily),
                bus_capacity: busCapacity,
                current_buses: currentBuses,
                bus_change: busChange,
                recommendation: action
            };
        });

        res.json(recommendations);
    });
});

/* ===============================
   6️⃣ WEEK-WISE OCCUPANCY ANALYSIS
================================= */
app.get("/api/weekwise-occupancy", (req, res) => {
    const selectedWeek = req.query.week;

    if (!selectedWeek) {
        return res.status(400).json({ error: "Week parameter required" });
    }

    const [year, month, weekOfMonth] = selectedWeek.split('-');

    const query = `
        SELECT 
            r.route_id,
            CONCAT(r.source, ' → ', r.destination) AS route_name,
            r.bus_capacity,
            r.num_buses,
            SUM(rt.tickets_sold) AS weeklyTickets,
            COUNT(DISTINCT DATE(rt.sale_date)) AS daysInWeek
        FROM routes r
        LEFT JOIN route_ticket_sales rt 
            ON r.route_id = rt.route_id
        WHERE YEAR(rt.sale_date) = ?
          AND MONTH(rt.sale_date) = ?
          AND CEIL(DAYOFMONTH(rt.sale_date) / 7) = ?
        GROUP BY r.route_id
        ORDER BY r.route_id
    `;

    db.query(query, [year, month, weekOfMonth], (err, results) => {
        if (err) {
            console.error("Week analysis error:", err);
            return res.status(500).json(err);
        }

        const analysis = results.map(row => {
            const daysInWeek = row.daysInWeek || 7;
            const weeklyTickets = row.weeklyTickets || 0;
            const avgDailyTickets = weeklyTickets / daysInWeek;
            const dailyCapacity = row.bus_capacity * row.num_buses;
            const occupancy = dailyCapacity ? ((avgDailyTickets / dailyCapacity) * 100).toFixed(2) : 0;

            const optimalBuses = Math.ceil(avgDailyTickets / row.bus_capacity);
            let recommendedBuses = row.num_buses;
            let busChange = 0;
            let action = "maintain";
            let status = "Optimal";

            if (parseFloat(occupancy) > 90) {
                recommendedBuses = Math.max(optimalBuses, row.num_buses + 1);
                busChange = recommendedBuses - row.num_buses;
                action = "add";
                status = "Overutilized";
            } else if (parseFloat(occupancy) < 50 && row.num_buses > 1) {
                recommendedBuses = Math.max(1, optimalBuses);
                busChange = row.num_buses - recommendedBuses;
                action = "reduce";
                status = "Underutilized";
            }

            return {
                route_id: row.route_id,
                route: row.route_name,
                weeklyTickets,
                avgDailyTickets: Math.round(avgDailyTickets),
                dailyCapacity,
                occupancy: parseFloat(occupancy),
                currentBuses: row.num_buses,
                recommendedBuses,
                busChange,
                action,
                status
            };
        });

        // Generate strategic suggestions
        const overutilized = analysis.filter(r => r.status === "Overutilized");
        const underutilized = analysis.filter(r => r.status === "Underutilized");
        const suggestions = [];

        underutilized.forEach(under => {
            overutilized.forEach(over => {
                if (under.busChange > 0 && over.busChange > 0) {
                    const transferBuses = Math.min(under.busChange, over.busChange);
                    suggestions.push({
                        from: under.route,
                        to: over.route,
                        buses: transferBuses,
                        reason: `Transfer ${transferBuses} bus(es) from underutilized ${under.route} (${under.occupancy}% occupancy) to overutilized ${over.route} (${over.occupancy}% occupancy)`
                    });
                }
            });
        });

        res.json({ analysis, suggestions });
    });
});

/* ===============================
   7️⃣ BUS REASSIGNMENT RECOMMENDATIONS
================================= */
app.get("/api/bus-reassignment", (req, res) => {

    const query = `
        SELECT 
            r.route_id,
            CONCAT(r.source, ' → ', r.destination) AS route_name,
            r.bus_capacity,
            r.num_buses,
            rt.sale_date,
            rt.tickets_sold
        FROM routes r
        LEFT JOIN route_ticket_sales rt 
            ON r.route_id = rt.route_id
        ORDER BY r.route_id, rt.sale_date
    `;

    db.query(query, (err, results) => {
        if (err) return res.status(500).json(err);

        // Group by route and calculate average daily occupancy
        const routeStats = {};

        results.forEach(row => {
            if (!routeStats[row.route_id]) {
                routeStats[row.route_id] = {
                    route_name: row.route_name,
                    bus_capacity: row.bus_capacity,
                    current_buses: row.num_buses,
                    total_tickets: 0,
                    days: 0
                };
            }
            routeStats[row.route_id].total_tickets += row.tickets_sold || 0;
            routeStats[row.route_id].days++;
        });

        const recommendations = [];

        Object.values(routeStats).forEach(route => {
            const avgDailyTickets = route.total_tickets / route.days;
            const currentCapacity = route.bus_capacity * route.current_buses;
            const avgOccupancy = (avgDailyTickets / currentCapacity) * 100;

            let action = "maintain";
            let recommendedBuses = route.current_buses;
            let busChange = 0;

            // Calculate optimal buses with 15% buffer for peak demand
            const optimalBuses = Math.ceil((avgDailyTickets * 1.15) / route.bus_capacity);

            if (avgOccupancy >= 85) {
                // High occupancy - add buses gradually
                if (avgOccupancy >= 95) {
                    // Critical: add 2 buses
                    recommendedBuses = route.current_buses + 2;
                } else {
                    // High: add 1 bus
                    recommendedBuses = route.current_buses + 1;
                }
                busChange = recommendedBuses - route.current_buses;
                action = "add";
            } else if (avgOccupancy <= 40) {
                // Low occupancy - reduce buses gradually
                if (avgOccupancy <= 25 && route.current_buses > 2) {
                    // Very low: reduce by 2 buses
                    recommendedBuses = Math.max(1, route.current_buses - 2);
                } else if (route.current_buses > 1) {
                    // Low: reduce by 1 bus
                    recommendedBuses = route.current_buses - 1;
                } else {
                    recommendedBuses = 1; // Minimum 1 bus
                }
                // Don't reduce below optimal
                recommendedBuses = Math.max(recommendedBuses, optimalBuses);
                busChange = route.current_buses - recommendedBuses;
                action = busChange > 0 ? "reduce" : "maintain";
            }

            recommendations.push({
                route: route.route_name,
                currentBuses: route.current_buses,
                recommendedBuses,
                busChange,
                action,
                avgOccupancy: avgOccupancy.toFixed(2),
                avgDailyTickets: Math.round(avgDailyTickets),
                currentCapacity,
                reason: action === "add"
                    ? `High occupancy (${avgOccupancy.toFixed(1)}%) - Add ${busChange} bus(es)`
                    : action === "reduce"
                        ? `Low occupancy (${avgOccupancy.toFixed(1)}%) - Reduce ${busChange} bus(es)`
                        : `Optimal occupancy (${avgOccupancy.toFixed(1)}%)`
            });
        });

        // Sort by priority (highest change first)
        recommendations.sort((a, b) => Math.abs(b.busChange) - Math.abs(a.busChange));

        res.json(recommendations);
    });
});

/* ===============================
   8️⃣ GET AVAILABLE WEEKS
================================= */
app.get("/api/available-weeks", (req, res) => {
    const query = `
        SELECT DISTINCT 
            YEAR(sale_date) AS year,
            MONTH(sale_date) AS month,
            CEIL(DAYOFMONTH(sale_date) / 7) AS week_of_month,
            MIN(sale_date) AS week_start,
            MAX(sale_date) AS week_end
        FROM route_ticket_sales
        WHERE sale_date IS NOT NULL
        GROUP BY YEAR(sale_date), MONTH(sale_date), week_of_month
        ORDER BY year DESC, month DESC, week_of_month DESC
    `;

    db.query(query, (err, results) => {
        if (err) {
            console.error("Available weeks error:", err);
            return res.status(500).json({ error: err.message });
        }

        if (!results || results.length === 0) {
            console.log("No weeks found in database");
            return res.json([]);
        }

        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

        const weeks = results.map(row => {
            const weekStart = new Date(row.week_start);
            const weekEnd = new Date(row.week_end);
            const monthName = monthNames[row.month - 1];

            return {
                value: `${row.year}-${row.month}-${row.week_of_month}`,
                label: `${monthName} Week ${row.week_of_month} (${weekStart.toISOString().split('T')[0]} to ${weekEnd.toISOString().split('T')[0]})`,
                year: row.year,
                month: row.month,
                week: row.week_of_month
            };
        });

        console.log("Available weeks:", weeks);
        res.json(weeks);
    });
});

/* ===============================
   9️⃣ TIME-BASED ROUTE ANALYSIS
================================= */
app.get("/api/time-latest-date", (req, res) => {
    const query = "SELECT DATE_FORMAT(MAX(sale_date), '%Y-%m-%d') AS latestDate FROM route_ticket_sales";

    db.query(query, (err, results) => {
        if (err) {
            console.error("Latest date error:", err);
            return res.status(500).json({ error: err.message });
        }

        res.json({ latestDate: results[0]?.latestDate || null });
    });
});

app.get("/api/time-analysis-data", (req, res) => {
    const { routeId, date, timeSlot } = req.query;
    const timeSlotOrder = "FIELD(rt.time_slot, '4-7 AM','7-11 AM','11-3 PM','3-6 PM','6-12 PM')";

    const filters = [];
    const filterParams = [];

    if (routeId) {
        filters.push("rt.route_id = ?");
        filterParams.push(routeId);
    }

    if (date) {
        filters.push("DATE(rt.sale_date) = ?");
        filterParams.push(date);
    }

    if (timeSlot) {
        filters.push("rt.time_slot = ?");
        filterParams.push(timeSlot);
    }

    const whereClause = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

    const routesQuery = `
        SELECT route_id, source, destination, bus_capacity, num_buses
        FROM routes
        ${routeId ? "WHERE route_id = ?" : ""}
        ORDER BY route_id
    `;

    const timeSlotQuery = `
        SELECT rt.time_slot, SUM(rt.tickets_sold) AS totalTickets
        FROM route_ticket_sales rt
        ${whereClause}
        GROUP BY rt.time_slot
        ORDER BY ${timeSlotOrder}
    `;

    const joinFilters = [];
    const joinParams = [];

    if (date) {
        joinFilters.push("DATE(rt.sale_date) = ?");
        joinParams.push(date);
    }

    if (timeSlot) {
        joinFilters.push("rt.time_slot = ?");
        joinParams.push(timeSlot);
    }

    const joinClause = joinFilters.length ? ` AND ${joinFilters.join(" AND ")}` : "";

    const routeTimeQuery = `
        SELECT
            r.route_id,
            r.source,
            r.destination,
            rt.time_slot,
            SUM(rt.tickets_sold) AS tickets_sold
        FROM routes r
        LEFT JOIN route_ticket_sales rt
            ON r.route_id = rt.route_id${joinClause}
        ${routeId ? "WHERE r.route_id = ?" : ""}
        GROUP BY r.route_id, rt.time_slot
        ORDER BY r.route_id
    `;

    const routeParams = routeId ? [routeId] : [];

    db.query(routesQuery, routeParams, (routesErr, routes) => {
        if (routesErr) {
            console.error("Time analysis routes error:", routesErr);
            return res.status(500).json({ error: routesErr.message });
        }

        db.query(timeSlotQuery, filterParams, (slotErr, timeSlotTotals) => {
            if (slotErr) {
                console.error("Time slot totals error:", slotErr);
                return res.status(500).json({ error: slotErr.message });
            }

            db.query(routeTimeQuery, [...joinParams, ...routeParams], (timeErr, routeTime) => {
                if (timeErr) {
                    console.error("Route time analysis error:", timeErr);
                    return res.status(500).json({ error: timeErr.message });
                }

                res.json({
                    routes,
                    timeSlotTotals,
                    routeTime
                });
            });
        });
    });
});
/* ===============================
   BUS REASSESSMENT APIs
================================= */

// 1️⃣ Get all routes (for dropdown)
app.get("/api/routes", (req, res) => {
    const query = "SELECT route_id, source, destination, num_buses, bus_capacity FROM routes";

    db.query(query, (err, results) => {
        if (err) {
            console.error("Routes error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results);
    });
});

// 2️⃣ Get reassignment history
app.get("/api/reassignment-history", (req, res) => {
    const query = `
        SELECT 
            l.buses_assigned,
            l.assigned_on,
            CONCAT(r1.source, ' → ', r1.destination) AS from_route,
            CONCAT(r2.source, ' → ', r2.destination) AS to_route
        FROM route_assignment_log l
        JOIN routes r1 ON l.from_route_id = r1.route_id
        JOIN routes r2 ON l.to_route_id = r2.route_id
        ORDER BY l.assigned_on DESC
    `;

    db.query(query, (err, results) => {
        if (err) {
            console.error("History error:", err);
            return res.status(500).json({ error: err.message });
        }
        res.json(results);
    });
});

// 3️⃣ Reassign buses (Transaction Safe with Week-based Validation)
app.post("/api/reassign-buses", (req, res) => {
    const { fromRoute, toRoute, buses, week } = req.body;

    if (!fromRoute || !toRoute || !buses || !week) {
        return res.status(400).json({ error: "All fields required including week" });
    }

    if (fromRoute === toRoute) {
        return res.status(400).json({ error: "Cannot reassign to same route" });
    }

    const [year, month, weekNum] = week.split('-').map(Number);

    const occupancyQuery = `
        SELECT 
            r.route_id,
            r.num_buses,
            r.bus_capacity,
            AVG(rts.tickets_sold) AS avg_tickets
        FROM routes r
        LEFT JOIN route_ticket_sales rts ON r.route_id = rts.route_id
        WHERE YEAR(rts.sale_date) = ? 
            AND MONTH(rts.sale_date) = ?
            AND CEIL(DAYOFMONTH(rts.sale_date) / 7) = ?
            AND r.route_id IN (?, ?)
        GROUP BY r.route_id
    `;

    db.query(occupancyQuery, [year, month, weekNum, fromRoute, toRoute], (err, occupancyData) => {
        if (err) return res.status(500).json({ error: err.message });

        const fromRouteData = occupancyData.find(r => r.route_id === fromRoute);
        const toRouteData = occupancyData.find(r => r.route_id === toRoute);

        if (!fromRouteData || !toRouteData) {
            return res.status(400).json({ error: "No data for selected week" });
        }

        const fromOccupancy =
            (fromRouteData.avg_tickets / (fromRouteData.bus_capacity * fromRouteData.num_buses)) * 100;
        const toOccupancy =
            (toRouteData.avg_tickets / (toRouteData.bus_capacity * toRouteData.num_buses)) * 100;

        if (fromOccupancy > 60) {
            return res.status(400).json({
                error: `Source route has ${fromOccupancy.toFixed(1)}% occupancy. Cannot remove buses from routes above 60%`
            });
        }

        if (toOccupancy < 70) {
            return res.status(400).json({
                error: `Destination route has ${toOccupancy.toFixed(1)}% occupancy. Only add buses to routes above 70%`
            });
        }

        db.beginTransaction(err => {
            if (err) return res.status(500).json({ error: err.message });

            db.query(
                "SELECT num_buses FROM routes WHERE route_id = ?",
                [fromRoute],
                (err, rows) => {
                    if (err) {
                        return db.rollback(() => {
                            res.status(500).json({ error: err.message });
                        });
                    }

                    if (!rows.length) {
                        return db.rollback(() => {
                            res.status(400).json({ error: "Invalid source route" });
                        });
                    }

                    const availableBuses = rows[0].num_buses;

                    if (availableBuses < buses || availableBuses - buses < 1) {
                        return db.rollback(() => {
                            res.status(400).json({ error: "Not enough buses or would leave route with 0 buses" });
                        });
                    }

                    db.query(
                        "UPDATE routes SET num_buses = num_buses - ? WHERE route_id = ?",
                        [buses, fromRoute],
                        err => {
                            if (err) {
                                return db.rollback(() => {
                                    res.status(500).json({ error: err.message });
                                });
                            }

                            db.query(
                                "UPDATE routes SET num_buses = num_buses + ? WHERE route_id = ?",
                                [buses, toRoute],
                                err => {
                                    if (err) {
                                        return db.rollback(() => {
                                            res.status(500).json({ error: err.message });
                                        });
                                    }

                                    db.query(
                                        "INSERT INTO route_assignment_log (from_route_id, to_route_id, buses_assigned) VALUES (?, ?, ?)",
                                        [fromRoute, toRoute, buses],
                                        err => {
                                            if (err) {
                                                return db.rollback(() => {
                                                    res.status(500).json({ error: err.message });
                                                });
                                            }

                                            db.commit(err => {
                                                if (err) {
                                                    return db.rollback(() => {
                                                        res.status(500).json({ error: err.message });
                                                    });
                                                }

                                                res.json({
                                                    success: true,
                                                    message: `${buses} bus(es) reassigned successfully`,
                                                    fromOccupancy: fromOccupancy.toFixed(1),
                                                    toOccupancy: toOccupancy.toFixed(1)
                                                });
                                            });
                                        }
                                    );
                                }
                            );
                        }
                    );
                }
            );
        });
    });

});

/* ===============================
   10️⃣ CHATBOT
================================= */
app.post("/api/chat", async (req, res) => {
    try {
        const message = typeof req.body.message === "string" ? req.body.message.trim() : "";
        if (!message) {
            return res.status(400).json({ error: "Message is required." });
        }

        const safeMessage = message.slice(0, MAX_CHAT_MESSAGE_LENGTH);
        const history = Array.isArray(req.body.history) ? req.body.history : [];
        const snapshot = await getDataSnapshot();
        const prompt = buildChatPrompt(snapshot, history, safeMessage);
        const reply = await callGemini(prompt);

        res.json({ reply, snapshotDate: snapshot.latestDate || null });
    } catch (err) {
        if (err && err.isGemini) {
            console.error("Gemini API error:", err.statusCode, err.details || "no details");
        } else {
            console.error("Chat error:", err);
        }

        res.status(err.statusCode || 500).json({
            error: getGeminiClientMessage(err)
        });
    }
});

/* ===============================
   START SERVER
================================= */
app.listen(5000, () => {
    console.log("Server running on http://localhost:5000/analysis.html");
    console.log("Time-based analysis page: http://localhost:5000/time-analysis.html");
    console.log("Reassessment page: http://localhost:5000/reassessment.html");
});