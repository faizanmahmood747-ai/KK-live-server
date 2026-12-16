import express from "express";
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";
import { registerAudioRoomRoutes } from "./audioRoomRoutes.js";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import nodemailer from "nodemailer";
// Keep existing call sites compatible with the modular Firebase Admin SDK.
const admin = {
    apps: getApps(),
    initializeApp,
    credential: { cert },
    auth: getAuth,
    firestore: Object.assign(getFirestore, { FieldValue, Timestamp }),
    messaging: getMessaging
};

const app = express();
app.use((req, res, next) => {
    res.setHeader("X-KK-Server", "KK-LIVE-PUSH-NOTIFICATIONS-1");
    console.log("KK LIVE REQUEST:", req.method, req.originalUrl);
    next();
});
app.use(express.json({ limit: "8mb" }));

// =====================================
// ENVIRONMENT VARIABLES
// =====================================

const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;

const ADMIN_UID = process.env.ADMIN_UID;

const IMAGEKIT_PUBLIC_KEY = process.env.IMAGEKIT_PUBLIC_KEY;
const IMAGEKIT_PRIVATE_KEY = process.env.IMAGEKIT_PRIVATE_KEY?.trim();
const IMAGEKIT_URL_ENDPOINT = process.env.IMAGEKIT_URL_ENDPOINT;

const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME?.trim();
const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY?.trim();
const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET?.trim();

// =====================================
// FIREBASE INITIALIZATION
// =====================================

let firebaseReady = false;

try {
    if (!admin.apps.length) {
        const rawJson = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").replace(/^\uFEFF/, "").trim();
        const rawBase64 = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64 || "").trim();
        if (!rawJson && !rawBase64) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing.");
        const candidates = [];
        if (rawBase64) candidates.push(Buffer.from(rawBase64, "base64").toString("utf8").replace(/^\uFEFF/, "").trim());
        if (rawJson) {
            const inlineBase64 = rawJson.match(/^base64\s*:\s*([A-Za-z0-9+/=\s]+)$/i);
            if (inlineBase64) candidates.push(Buffer.from(inlineBase64[1].replace(/\s/g, ""), "base64").toString("utf8").replace(/^\uFEFF/, "").trim());
            candidates.push(rawJson);
        }
        let serviceAccount = null;
        let parseError = null;
        for (const candidate of candidates) {
            try {
                let parsed = JSON.parse(candidate);
                if (typeof parsed === "string") parsed = JSON.parse(parsed);
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { serviceAccount = parsed; break; }
            } catch (error) { parseError = error; }
        }
        if (!serviceAccount) throw new Error(`Firebase service-account JSON is invalid${parseError?.message ? `: ${parseError.message}` : "."}`);
        if (serviceAccount.type !== "service_account" || !serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) throw new Error("Firebase service-account JSON is missing required fields.");
        serviceAccount.private_key = String(serviceAccount.private_key).replace(/\\n/g, "\n");
        admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
    firebaseReady = true;
    console.log("Firebase initialized successfully.");
} catch (error) {
    console.error("Firebase initialization error:", error.message);
}

const db = firebaseReady ? admin.firestore() : null;

// =====================================
// GIFTS
// =====================================

const GIFTS = [
    { id: "rose", name: "Rose", price: 50, emoji: "🌹" },
    { id: "heart", name: "Heart", price: 200, emoji: "❤️" },
    { id: "diamond", name: "Diamond", price: 500, emoji: "💎" },
    { id: "crown", name: "Crown", price: 1000, emoji: "👑" },
    { id: "rocket", name: "Rocket", price: 5000, emoji: "🚀" },
    { id: "lion", name: "Lion", price: 10000, emoji: "🦁" }
];

// =====================================
// RECHARGE PACKAGES
// =====================================

const RECHARGE_PACKAGES = {
    100: 4000,
    500: 20000,
    1000: 40000,
    2000: 80000,
    5000: 200000
};

// =====================================
// VIP PLANS
// =====================================

const VIP_PLANS = {
    1: { level: 1, name: "VIP 1", price: 10000 },
    2: { level: 2, name: "VIP 2", price: 40000 },
    3: { level: 3, name: "VIP 3", price: 100000 },
    4: { level: 4, name: "VIP 4", price: 160000 },
    5: { level: 5, name: "VIP 5", price: 230000 },
    6: { level: 6, name: "VIP 6", price: 310000 },
    7: { level: 7, name: "VIP 7", price: 400000 },
    8: { level: 8, name: "VIP 8", price: 500000 },
    9: { level: 9, name: "VIP 9", price: 610000 },
    10: { level: 10, name: "VIP 10", price: 730000 },
    11: { level: 11, name: "VIP 11", price: 860000 },
    12: { level: 12, name: "VIP 12", price: 1000000 }
};

const PROFILE_STORE_ITEMS = [
    { id: "frame_gold", name: "Royal Gold Frame", description: "A premium gold profile border.", emoji: "👑", price: 5000, kind: "frame" },
    { id: "frame_purple", name: "Purple Neon Frame", description: "A bright purple profile border.", emoji: "💜", price: 5000, kind: "frame" },
    { id: "frame_red", name: "Ruby Red Frame", description: "A bold red profile border.", emoji: "❤️", price: 5000, kind: "frame" }
];

// =====================================
// WITHDRAWAL SETTINGS
// =====================================

const WITHDRAWAL_GIFT_COINS = 200000;
const WITHDRAWAL_DIAMONDS = 60000;
const WITHDRAWAL_AMOUNT = 1500;

// =====================================
// HELPERS
// =====================================

function validText(value, maxLength = 200) {
    return typeof value === "string" &&
        value.trim().length > 0 &&
        value.trim().length <= maxLength;
}

function validUid(value) {
    return typeof value === "string" &&
        value.length >= 5 &&
        value.length <= 150;
}

function dateValue() {
    return admin.firestore.FieldValue.serverTimestamp();
}

async function recordInboxUpdate(uid, update) {
    if (!firebaseReady || !validUid(uid)) return;
    await db.collection("users").doc(uid).collection("inbox_updates").add({
        category: update.category === "events" ? "events" : "notifications",
        type: String(update.type || "activity").slice(0, 40),
        title: String(update.title || "K.K Live update").slice(0, 100),
        body: String(update.body || "").slice(0, 240),
        actorUid: String(update.actorUid || "").slice(0, 150),
        isRead: false,
        createdAt: dateValue()
    });
}

async function sendPushNotification(uid, title, body, data = {}) {
    if (!firebaseReady || !validUid(uid)) return;
    const tokens = await db.collection("users").doc(uid).collection("fcmTokens").get();
    await Promise.allSettled(tokens.docs.map(async tokenDoc => {
        const token = tokenDoc.get("token");
        if (!validText(token, 4096)) return;
        try {
            const safeData = Object.fromEntries(
                Object.entries(data).map(([key, value]) => [key, String(value ?? "")])
            );
            await admin.messaging().send({
                token,
                notification: { title, body },
                data: safeData
            });
        } catch (error) {
            const code = error?.code || "";
            if (code.includes("registration-token-not-registered") || code.includes("invalid-registration-token")) {
                await tokenDoc.ref.delete().catch(() => {});
            }
            console.warn("Push notification delivery failed:", code || error.message);
        }
    }));
}

function sendError(res, status, message) {
    return res.status(status).json({
        success: false,
        message
    });
}

function normalizeEmail(email) {
    return String(email || "").trim().toLowerCase();
}

function emailOtpDocId(email) {
    return createHash("sha256").update(email).digest("hex");
}

function hashEmailOtp(email, code) {
    const secret = process.env.EMAIL_OTP_SECRET || process.env.GMAIL_APP_PASSWORD;
    if (!secret) throw new Error("EMAIL_OTP_SECRET_MISSING");
    return createHmac("sha256", secret.replace(/\s/g, ""))
        .update(`${email}:${code}`)
        .digest("hex");
}

function otpMatches(expected, actual) {
    const expectedBytes = Buffer.from(String(expected || ""), "hex");
    const actualBytes = Buffer.from(String(actual || ""), "hex");
    return expectedBytes.length === actualBytes.length &&
        expectedBytes.length > 0 &&
        timingSafeEqual(expectedBytes, actualBytes);
}

function gmailTransport() {
    const user = process.env.GMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) throw new Error("GMAIL_SMTP_NOT_CONFIGURED");
    return nodemailer.createTransport({
        service: "gmail",
        auth: { user, pass: pass.replace(/\s/g, "") }
    });
}

app.post("/auth/signup/send-code", requireFirebase, async (req, res) => {
    try {
        const email = normalizeEmail(req.body?.email);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
            return sendError(res, 400, "Enter a valid Gmail address.");
        }

        try {
            await admin.auth().getUserByEmail(email);
            return sendError(res, 409, "This email already has an account. Please log in.");
        } catch (error) {
            if (error.code !== "auth/user-not-found") throw error;
        }

        const otpRef = db.collection("email_signup_otps").doc(emailOtpDocId(email));
        const previousOtp = await otpRef.get();
        const now = Date.now();
        const sentAtMs = Number(previousOtp.get("sentAtMs") || 0);
        if (sentAtMs && now - sentAtMs < 60_000) {
            return sendError(res, 429, "Please wait one minute before requesting another code.");
        }

        const code = String(randomInt(100000, 1000000));
        await otpRef.set({
            email,
            codeHash: hashEmailOtp(email, code),
            attempts: 0,
            sentAtMs: now,
            expiresAtMs: now + 10 * 60 * 1000
        });

        try {
            await gmailTransport().sendMail({
                from: `K.K Live <${process.env.GMAIL_USER}>`,
                to: email,
                subject: "Your K.K Live signup code",
                text: `Your K.K Live verification code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
                html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#17120a"><h2>K.K Live verification</h2><p>Enter this code in K.K Live to create your account:</p><p style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#a36a00">${code}</p><p>This code expires in 10 minutes. If you did not request it, ignore this email.</p></div>`
            });
        } catch (error) {
            await otpRef.delete().catch(() => {});
            console.error("Signup verification email error:", error.message);
            return sendError(res, 502, "Could not send the code. Check the Gmail app password in Vercel.");
        }

        return res.json({ success: true, message: "Verification code sent to your email." });
    } catch (error) {
        console.error("Signup code request error:", error);
        return sendError(res, 500, "Could not send a signup code.");
    }
});

app.post("/auth/signup/verify-code", requireFirebase, async (req, res) => {
    let createdUser = null;
    try {
        const email = normalizeEmail(req.body?.email);
        const code = String(req.body?.code || "").trim();
        const name = String(req.body?.name || "").trim().slice(0, 80);
        const password = String(req.body?.password || "");
        const country = String(req.body?.country || "Pakistan").trim().slice(0, 80);

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !/^\d{6}$/.test(code)) {
            return sendError(res, 400, "Enter the email and 6-digit code correctly.");
        }
        if (!name || password.length < 6) {
            return sendError(res, 400, "Enter your name and a password of at least 6 characters.");
        }

        const otpRef = db.collection("email_signup_otps").doc(emailOtpDocId(email));
        const otpDoc = await otpRef.get();
        if (!otpDoc.exists) return sendError(res, 400, "Request a new code first.");
        const otp = otpDoc.data() || {};
        if (Date.now() > Number(otp.expiresAtMs || 0)) {
            await otpRef.delete().catch(() => {});
            return sendError(res, 410, "The code expired. Request a new one.");
        }
        if (Number(otp.attempts || 0) >= 5) {
            return sendError(res, 429, "Too many incorrect attempts. Request a new code.");
        }
        if (!otpMatches(otp.codeHash, hashEmailOtp(email, code))) {
            await otpRef.update({ attempts: admin.firestore.FieldValue.increment(1) });
            return sendError(res, 400, "That code is incorrect. Check Gmail and try again.");
        }

        createdUser = await admin.auth().createUser({
            email,
            password,
            displayName: name,
            emailVerified: true
        });
        const userData = {
            name,
            displayName: name,
            email,
            country,
            uid: createdUser.uid,
            coins: 0,
            vipLevel: 0,
            createdAt: dateValue()
        };
        await db.collection("users").doc(createdUser.uid).set(userData, { merge: true });
        const customToken = await admin.auth().createCustomToken(createdUser.uid);
        await otpRef.delete();
        return res.json({ success: true, customToken, message: "Email verified and account created." });
    } catch (error) {
        if (createdUser?.uid) {
            await db.collection("users").doc(createdUser.uid).delete().catch(() => {});
            await admin.auth().deleteUser(createdUser.uid).catch(() => {});
        }
        if (error.code === "auth/email-already-exists") {
            return sendError(res, 409, "This email already has an account. Please log in.");
        }
        console.error("Signup code verification error:", error);
        return sendError(res, 500, "Could not verify the code or create the account.");
    }
});

// =====================================
// AUTHENTICATION
// =====================================

async function authenticateUser(req, res, next) {
    try {
        if (!firebaseReady) {
            return sendError(res, 500, "Firebase is not configured.");
        }

        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return sendError(res, 401, "Authentication token required.");
        }

        const token = authHeader.substring(7);
        req.user = await admin.auth().verifyIdToken(token);

        next();
    } catch (error) {
        console.error("Authentication error:", error.message);
        return sendError(res, 401, "Invalid or expired login token.");
    }
}

function requireFirebase(req, res, next) {
    if (!firebaseReady) {
        return sendError(res, 500, "Firebase is not configured.");
    }

    next();
}

function adminOnly(req, res, next) {
    if (!ADMIN_UID || req.user.uid !== ADMIN_UID) {
        return sendError(res, 403, "Admin access denied.");
    }

    next();
}

// =====================================
// IMAGEKIT SCREENSHOT UPLOAD
// =====================================

// =====================================
// IMAGEKIT PROFILE PHOTO UPLOAD
// =====================================

app.post(
    "/upload/profile-photo",
    authenticateUser,
    async (req, res) => {
        try {
            if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
                return sendError(res, 500, "Cloudinary environment variables are missing.");
            }

            if (!/^[a-zA-Z0-9_-]+$/.test(CLOUDINARY_CLOUD_NAME)) {
                return sendError(res, 500, "Cloudinary cloud name is invalid.");
            }

            const { file, mimeType } = req.body || {};
            if (!file || !mimeType) {
                return sendError(res, 400, "Image file and image type are required.");
            }

            const extensionByMime = {
                "image/jpeg": "jpg",
                "image/png": "png",
                "image/webp": "webp"
            };
            const extension = extensionByMime[mimeType];
            if (!extension) {
                return sendError(res, 400, "Only JPG, PNG and WEBP images are allowed.");
            }

            const base64Data = String(file).replace(
                /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
                ""
            );
            const imageBuffer = Buffer.from(base64Data, "base64");
            if (imageBuffer.length === 0 || imageBuffer.length > 3 * 1024 * 1024) {
                return sendError(res, 400, "Image must be smaller than 3 MB.");
            }

            const safeFileName = `profile_${req.user.uid}_${Date.now()}.${extension}`;
            const formData = new FormData();
            formData.append(
                "file",
                new Blob([imageBuffer], { type: mimeType }),
                safeFileName
            );
            formData.append("folder", "KKLive/ProfilePhotos");
            formData.append("public_id", safeFileName.replace(/\.[^.]+$/, ""));

            const credentials = Buffer.from(
                `${CLOUDINARY_API_KEY}:${CLOUDINARY_API_SECRET}`
            ).toString("base64");
            const response = await fetch(
                `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
                {
                    method: "POST",
                    headers: { Authorization: `Basic ${credentials}` },
                    body: formData
                }
            );

            const responseText = await response.text();
            let data;
            try {
                data = JSON.parse(responseText);
            } catch {
                return sendError(res, 502, "Cloudinary returned an unreadable response.");
            }

            if (!response.ok) {
                const message = data.error?.message || "Cloudinary upload failed.";
                console.error("Cloudinary profile upload failed:", response.status, message);
                return sendError(res, 502, message);
            }
            if (!data.secure_url) {
                return sendError(res, 502, "Cloudinary did not return a photo URL.");
            }

            return res.json({
                success: true,
                message: "Profile photo uploaded successfully.",
                url: data.secure_url,
                publicId: data.public_id || null
            });
        } catch (error) {
            console.error("Cloudinary profile photo upload error:", error);
            return sendError(res, 500, "Profile photo upload failed.");
        }
    }
);
app.post(
    "/upload/recharge-screenshot",
    authenticateUser,
    async (req, res) => {
        try {
            if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
                return sendError(res, 500, "Cloudinary environment variables are missing.");
            }

            if (!/^[a-zA-Z0-9_-]+$/.test(CLOUDINARY_CLOUD_NAME)) {
                return sendError(res, 500, "Cloudinary cloud name is invalid.");
            }

            const { file, fileName, mimeType } = req.body || {};
            if (!file || !fileName || !mimeType) {
                return sendError(res, 400, "Image file, file name and image type are required.");
            }

            const extensionByMime = {
                "image/jpeg": "jpg",
                "image/png": "png",
                "image/webp": "webp"
            };
            const extension = extensionByMime[mimeType];
            if (!extension) {
                return sendError(res, 400, "Only JPG, PNG and WEBP images are allowed.");
            }

            const base64Data = String(file).replace(
                /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
                ""
            );
            const imageBuffer = Buffer.from(base64Data, "base64");
            if (imageBuffer.length === 0 || imageBuffer.length > 3 * 1024 * 1024) {
                return sendError(res, 400, "Screenshot must be smaller than 3 MB.");
            }

            const safeFileName = `recharge_${req.user.uid}_${Date.now()}.${extension}`;
            const formData = new FormData();
            formData.append("file", new Blob([imageBuffer], { type: mimeType }), safeFileName);
            formData.append("folder", "KKLive/RechargeScreenshots");
            formData.append("public_id", safeFileName.replace(/\.[^.]+$/, ""));

            const credentials = Buffer.from(
                `${CLOUDINARY_API_KEY}:${CLOUDINARY_API_SECRET}`
            ).toString("base64");
            const response = await fetch(
                `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
                {
                    method: "POST",
                    headers: { Authorization: `Basic ${credentials}` },
                    body: formData
                }
            );

            const responseText = await response.text();
            let data;
            try {
                data = JSON.parse(responseText);
            } catch {
                return sendError(res, 502, "Cloudinary returned an unreadable response.");
            }

            if (!response.ok) {
                const message = data.error?.message || "Cloudinary screenshot upload failed.";
                console.error("Cloudinary recharge screenshot upload failed:", response.status, message);
                return sendError(res, 502, message);
            }
            if (!data.secure_url) {
                return sendError(res, 502, "Cloudinary did not return a screenshot URL.");
            }

            return res.json({
                success: true,
                message: "Payment screenshot uploaded successfully.",
                url: data.secure_url,
                publicId: data.public_id || null
            });
        } catch (error) {
            console.error("Cloudinary recharge screenshot upload error:", error);
            return sendError(res, 500, "Screenshot upload failed.");
        }
    }
);
// =====================================
// SERVER HEALTH CHECK
// =====================================

app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "KK Live server is running.",
        firebaseReady,
        livekitConfigured: Boolean(
            LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET
        ),
        imagekitConfigured: Boolean(IMAGEKIT_PUBLIC_KEY && IMAGEKIT_PRIVATE_KEY && IMAGEKIT_URL_ENDPOINT),
        cloudinaryConfigured: Boolean(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET)
    });
});

// =====================================
// GET GIFTS
// =====================================

app.get("/gifts", (req, res) => {
    res.json({ success: true, gifts: GIFTS });
});

// =====================================
// MUTUAL FOLLOW INBOX
// =====================================

function inboxChatId(uidA, uidB) {
    return [uidA, uidB].sort().join("__");
}

async function usersMutuallyFollow(uidA, uidB) {
    const forwardRef = db.collection("users").doc(uidA).collection("following").doc(uidB);
    const reverseRef = db.collection("users").doc(uidB).collection("following").doc(uidA);
    const [forward, reverse] = await Promise.all([forwardRef.get(), reverseRef.get()]);
    return forward.exists && reverse.exists;
}

app.get("/inbox/people", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const userRef = db.collection("users").doc(uid);
        const [usersSnapshot, followingSnapshot, followersSnapshot] = await Promise.all([
            db.collection("users").limit(300).get(),
            userRef.collection("following").get(),
            userRef.collection("followers").get()
        ]);
        const following = new Set(followingSnapshot.docs.map(doc => doc.id));
        const followers = new Set(followersSnapshot.docs.map(doc => doc.id));
        const people = usersSnapshot.docs.filter(doc => doc.id !== uid).map(doc => {
            const data = doc.data();
            const youFollow = following.has(doc.id);
            const followsYou = followers.has(doc.id);
            return {
                uid: doc.id,
                displayName: String(data.displayName || data.name || "KK Live User").slice(0, 80),
                youFollow,
                followsYou,
                canMessage: youFollow && followsYou
            };
        });
        return res.json({ success: true, followingCount: following.size, followersCount: followers.size, people });
    } catch (error) {
        console.error("Inbox people error:", error);
        return sendError(res, 500, "Unable to load Inbox users.");
    }
});

app.get("/inbox/updates", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const category = req.query.category;
        if (!["events", "notifications"].includes(category)) {
            return sendError(res, 400, "Choose Events or Notifications.");
        }
        const snapshot = await db.collection("users").doc(req.user.uid)
            .collection("inbox_updates").where("category", "==", category).limit(100).get();
        const updates = snapshot.docs.map(doc => {
            const data = doc.data() || {};
            const createdAt = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : "";
            return {
                id: doc.id,
                type: data.type || "activity",
                title: data.title || "K.K Live update",
                body: data.body || "",
                actorUid: data.actorUid || "",
                isRead: Boolean(data.isRead),
                createdAt,
                sortTime: createdAt ? Date.parse(createdAt) : 0
            };
        }).sort((a, b) => b.sortTime - a.sortTime).map(({ sortTime, ...item }) => item);
        return res.json({ success: true, updates });
    } catch (error) {
        console.error("Inbox updates error:", error);
        return sendError(res, 500, "Unable to load Inbox updates.");
    }
});

app.post("/inbox/updates/read", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const category = req.body?.category;
        if (!["events", "notifications"].includes(category)) {
            return sendError(res, 400, "Choose Events or Notifications.");
        }
        const snapshot = await db.collection("users").doc(req.user.uid)
            .collection("inbox_updates").where("category", "==", category).limit(100).get();
        const batch = db.batch();
        snapshot.docs.forEach(doc => batch.update(doc.ref, { isRead: true }));
        if (!snapshot.empty) await batch.commit();
        return res.json({ success: true, markedRead: snapshot.size });
    } catch (error) {
        console.error("Inbox update read error:", error);
        return sendError(res, 500, "Unable to mark Inbox updates as read.");
    }
});

app.post("/follow/:targetUid", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const targetUid = req.params.targetUid;
        if (!validUid(targetUid) || targetUid === uid) {
            return sendError(res, 400, "Invalid user to follow.");
        }
        const targetRef = db.collection("users").doc(targetUid);
        const followingRef = db.collection("users").doc(uid).collection("following").doc(targetUid);
        const followerRef = targetRef.collection("followers").doc(uid);
        await db.runTransaction(async transaction => {
            const target = await transaction.get(targetRef);
            if (!target.exists) throw new Error("FOLLOW_TARGET_NOT_FOUND");
            transaction.set(followingRef, { uid: targetUid, followedAt: dateValue() }, { merge: true });
            transaction.set(followerRef, { uid, followedAt: dateValue() }, { merge: true });
        });
        return res.json({ success: true, following: true, canMessage: await usersMutuallyFollow(uid, targetUid) });
    } catch (error) {
        if (error.message === "FOLLOW_TARGET_NOT_FOUND") return sendError(res, 404, "User not found.");
        console.error("Follow user error:", error);
        return sendError(res, 500, "Unable to follow user.");
    }
});

app.delete("/follow/:targetUid", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const targetUid = req.params.targetUid;
        if (!validUid(targetUid) || targetUid === uid) return sendError(res, 400, "Invalid user to unfollow.");
        const batch = db.batch();
        batch.delete(db.collection("users").doc(uid).collection("following").doc(targetUid));
        batch.delete(db.collection("users").doc(targetUid).collection("followers").doc(uid));
        await batch.commit();
        return res.json({ success: true, following: false, canMessage: false });
    } catch (error) {
        console.error("Unfollow user error:", error);
        return sendError(res, 500, "Unable to unfollow user.");
    }
});

app.post("/notifications/register", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const token = req.body?.token;
        if (!validText(token, 4096)) return sendError(res, 400, "A valid notification token is required.");
        const uid = req.user.uid;
        const tokenId = createHash("sha256").update(token.trim()).digest("hex");
        await db.collection("users").doc(uid).collection("fcmTokens").doc(tokenId).set({
            token: token.trim(),
            updatedAt: dateValue()
        }, { merge: true });
        return res.json({ success: true });
    } catch (error) {
        console.error("Notification token registration error:", error);
        return sendError(res, 500, "Could not register this device for notifications.");
    }
});

app.post("/notifications/live-start", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const hostUid = req.user.uid;
        const liveType = req.body?.liveType;
        const roomName = String(req.body?.roomName || "").trim();
        const roomTitle = String(req.body?.roomTitle || "").trim().slice(0, 100);
        if (!["video", "voice"].includes(liveType) || !validText(roomName, 150)) {
            return sendError(res, 400, "Live room details are invalid.");
        }

        let isActiveHostRoom = false;
        if (liveType === "video") {
            const liveSnapshot = await db.collection("live_sessions")
                .where("roomName", "==", roomName).limit(20).get();
            isActiveHostRoom = liveSnapshot.docs.some(doc => {
                const session = doc.data() || {};
                return session.hostUid === hostUid && session.status === "live";
            });
        } else {
            const audioRoom = await db.collection("audio_rooms").doc(hostUid).get();
            const room = audioRoom.exists ? audioRoom.data() || {} : {};
            isActiveHostRoom = room.ownerUid === hostUid && room.roomName === roomName && room.status === "active";
        }
        if (!isActiveHostRoom) return sendError(res, 409, "Start your live room before notifying followers.");

        const [followers, hostProfile] = await Promise.all([
            db.collection("users").doc(hostUid).collection("followers").limit(500).get(),
            db.collection("users").doc(hostUid).get()
        ]);
        const host = hostProfile.exists ? hostProfile.data() || {} : {};
        const hostName = String(host.displayName || host.name || "A K.K Live host").slice(0, 80);
        const title = `${hostName} is live now`;
        const body = `${roomTitle || (liveType === "voice" ? "Voice room" : "Video live")} is live. Open K.K Live to join.`;

        await Promise.allSettled(followers.docs.map(doc => {
            const followerUid = doc.get("uid") || doc.id;
            if (!validUid(followerUid) || followerUid === hostUid) return Promise.resolve();
            return sendPushNotification(followerUid, title, body, {
                type: "live_started",
                liveType,
                hostUid,
                roomName
            });
        }));
        return res.json({ success: true, followersNotified: followers.size });
    } catch (error) {
        console.error("Live start notification error:", error);
        return sendError(res, 500, "Could not notify followers about this live.");
    }
});

app.get("/settings/notifications", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const userDoc = await db.collection("users").doc(req.user.uid).get();
        const user = userDoc.exists ? userDoc.data() : {};
        return res.json({
            success: true,
            enabled: user.messageNotificationsEnabled !== false
        });
    } catch (error) {
        console.error("Notification settings read error:", error);
        return sendError(res, 500, "Unable to load notification settings.");
    }
});

app.post("/settings/notifications", authenticateUser, requireFirebase, async (req, res) => {
    try {
        if (typeof req.body?.enabled !== "boolean") {
            return sendError(res, 400, "Choose whether notifications should be on or off.");
        }
        await db.collection("users").doc(req.user.uid).set({
            messageNotificationsEnabled: req.body.enabled,
            updatedAt: dateValue()
        }, { merge: true });
        return res.json({ success: true, enabled: req.body.enabled });
    } catch (error) {
        console.error("Notification settings save error:", error);
        return sendError(res, 500, "Unable to save notification settings.");
    }
});
app.get("/messages/:otherUid", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const otherUid = req.params.otherUid;
        if (!validUid(otherUid) || otherUid === uid) return sendError(res, 400, "Invalid message recipient.");
        if (!(await usersMutuallyFollow(uid, otherUid))) return sendError(res, 403, "Follow each other before messaging.");
        const chatId = inboxChatId(uid, otherUid);
        const snapshot = await db.collection("chats").doc(chatId).collection("messages")
            .orderBy("createdAt", "desc").limit(100).get();
        const messages = snapshot.docs.reverse().map(doc => {
            const data = doc.data();
            return {
                id: doc.id,
                senderUid: data.senderUid || "",
                recipientUid: data.recipientUid || "",
                text: data.text || "",
                createdAt: data.createdAt?.toMillis?.() || 0
            };
        });
        return res.json({ success: true, messages });
    } catch (error) {
        console.error("Inbox messages error:", error);
        return sendError(res, 500, "Unable to load messages.");
    }
});

app.post("/messages/:otherUid", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const otherUid = req.params.otherUid;
        const text = req.body?.text;
        if (!validUid(otherUid) || otherUid === uid) return sendError(res, 400, "Invalid message recipient.");
        if (!validText(text, 2000)) return sendError(res, 400, "Message must contain 1 to 2,000 characters.");

        const chatId = inboxChatId(uid, otherUid);
        const chatRef = db.collection("chats").doc(chatId);
        const messageRef = chatRef.collection("messages").doc();
        const forwardRef = db.collection("users").doc(uid).collection("following").doc(otherUid);
        const reverseRef = db.collection("users").doc(otherUid).collection("following").doc(uid);
        await db.runTransaction(async transaction => {
            const [forward, reverse] = await Promise.all([
                transaction.get(forwardRef),
                transaction.get(reverseRef)
            ]);
            if (!forward.exists || !reverse.exists) throw new Error("MUTUAL_FOLLOW_REQUIRED");
            transaction.set(messageRef, {
                senderUid: uid,
                recipientUid: otherUid,
                text: text.trim(),
                createdAt: dateValue()
            });
            transaction.set(chatRef, {
                participants: [uid, otherUid],
                lastMessage: text.trim().slice(0, 300),
                lastSenderUid: uid,
                updatedAt: dateValue()
            }, { merge: true });
        });
        // Notification delivery is best-effort: a push failure must not undo a saved message.
        try {
            await recordInboxUpdate(otherUid, {
                category: "notifications",
                type: "message",
                title: "New message",
                body: "You received a new K.K Live message. Open Inbox to read it.",
                actorUid: uid
            }).catch(error => console.warn("Inbox message update save failed:", error.message));
            const [recipientTokens, senderProfile, recipientProfile] = await Promise.all([
                db.collection("users").doc(otherUid).collection("fcmTokens").get(),
                db.collection("users").doc(uid).get(),
                db.collection("users").doc(otherUid).get()
            ]);
            if (recipientProfile.exists && recipientProfile.get("messageNotificationsEnabled") === false) {
                return res.json({ success: true, messageId: messageRef.id, notificationSkipped: true });
            }
            const senderData = senderProfile.exists ? senderProfile.data() : {};
            const senderName = String(senderData.displayName || senderData.name || "KK Live user").slice(0, 80);
            await Promise.allSettled(recipientTokens.docs.map(async tokenDoc => {
                const fcmToken = tokenDoc.get("token");
                if (!validText(fcmToken, 4096)) return;
                try {
                    await admin.messaging().send({
                        token: fcmToken,
                        notification: {
                            title: `${senderName} sent you a message`,
                            body: "Open K.K Live to read your message."
                        },
                        data: {
                            type: "direct_message",
                            senderUid: uid,
                            chatId
                        }
                    });
                } catch (pushError) {
                    const code = pushError?.code || "";
                    if (code.includes("registration-token-not-registered") || code.includes("invalid-registration-token")) {
                        await tokenDoc.ref.delete().catch(() => {});
                    }
                    console.warn("Push notification delivery failed:", code || pushError.message);
                }
            }));
        } catch (pushError) {
            console.warn("Push notification lookup failed:", pushError.message);
        }
        return res.json({ success: true, messageId: messageRef.id });
    } catch (error) {
        if (error.message === "MUTUAL_FOLLOW_REQUIRED") return sendError(res, 403, "Follow each other before messaging.");
        console.error("Send inbox message error:", error);
        return sendError(res, 500, "Unable to send message.");
    }
});
// =====================================
// LIVEKIT TOKEN
// =====================================

app.get("/token", authenticateUser, requireFirebase, async (req, res) => {
    try {
        if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) return sendError(res, 500, "LiveKit is not configured.");
        const { room } = req.query;
        const identity = req.user.uid;
        if (!validText(room, 180) || !validUid(identity) || typeof room !== "string" || !room.startsWith("live_")) return sendError(res, 400, "A valid live room is required.");
        const sessionId = room.slice("live_".length);
        if (!sessionId || sessionId.length > 150 || room !== `live_${sessionId}`) return sendError(res, 400, "A valid live room is required.");
        const sessionSnapshot = await db.collection("live_sessions").doc(sessionId).get();
        if (!sessionSnapshot.exists) return sendError(res, 404, "Live session not found.");
        const session = sessionSnapshot.data() || {};
        const roomName = String(session.roomName || `live_${sessionId}`);
        const isHost = session.hostUid === identity;
        const blockedUids = Array.isArray(session.blockedUids) ? session.blockedUids : [];
        if (blockedUids.includes(identity)) return sendError(res, 403, "The host blocked you from this live.");
        if (roomName !== room || (isHost ? !["starting", "live"].includes(session.status) : session.status !== "live")) return sendError(res, 409, "This live room is not available.");
        const canPublish = isHost;
        const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity, ttl: "6h" });
        token.addGrant({
            roomJoin: true,
            room,
            canPublish,
            canPublishSources: canPublish ? [TrackSource.MICROPHONE, TrackSource.CAMERA] : [],
            canSubscribe: true,
            canPublishData: true
        });
        return res.json({ success: true, token: await token.toJwt(), url: LIVEKIT_URL, room, identity, canPublish });
    } catch (error) {
        console.error("LiveKit token error:", error.message);
        return sendError(res, 500, "Unable to create live room token.");
    }
});// VIP PLANS
// =====================================

app.get(
    "/vip/plans",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;

            const [userDoc, walletDoc] = await Promise.all([
                db.collection("users").doc(uid).get(),
                db.collection("wallets").doc(uid).get()
            ]);

            const userData = userDoc.exists ? userDoc.data() : {};
            const walletData = walletDoc.exists ? walletDoc.data() : {};

            res.json({
                success: true,
                plans: Object.values(VIP_PLANS),
                vipLevel: Math.max(
                    Number(userData.vipLevel || 0),
                    Number(walletData.vipLevel || 0)
                ),
                vipLifetime: Boolean(
                    userData.vipLifetime || walletData.vipLifetime
                ),
                coins: Number(walletData.coins ?? userData.coins ?? 0)
            });
        } catch (error) {
            console.error("VIP plans error:", error);
            return sendError(res, 500, "Unable to load VIP plans.");
        }
    }
);

// =====================================
// VIP PURCHASE
// =====================================

app.post(
    "/vip/purchase",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;
            const level = Number(req.body?.level);

            if (!Number.isInteger(level) || !VIP_PLANS[level]) {
                return sendError(res, 400, "Invalid VIP level.");
            }

            const plan = VIP_PLANS[level];
            const userRef = db.collection("users").doc(uid);
            const walletRef = db.collection("wallets").doc(uid);
            const logRef = db.collection("admin_logs").doc();

            let updatedCoins = 0;

            await db.runTransaction(async transaction => {
                const [userDoc, walletDoc] = await Promise.all([
                    transaction.get(userRef),
                    transaction.get(walletRef)
                ]);

                const user = userDoc.exists ? userDoc.data() : {};
                const wallet = walletDoc.exists ? walletDoc.data() : {};

                const currentVip = Math.max(
                    Number(user.vipLevel || 0),
                    Number(wallet.vipLevel || 0)
                );

                if (level <= currentVip) {
                    throw new Error("VIP_ALREADY_OWNED");
                }

                const coins = Number(wallet.coins ?? user.coins ?? 0);

                if (!Number.isSafeInteger(coins) || coins < 0) {
                    throw new Error("INVALID_WALLET_BALANCE");
                }

                if (coins < plan.price) {
                    throw new Error("INSUFFICIENT_COINS");
                }

                updatedCoins = coins - plan.price;

                const vipData = {
                    vipLevel: plan.level,
                    vipName: plan.name,
                    vipLifetime: true,
                    vipPurchasePrice: plan.price,
                    vipPurchasedAt: dateValue(),
                    updatedAt: dateValue()
                };

                transaction.set(
                    walletRef,
                    { coins: updatedCoins, ...vipData },
                    { merge: true }
                );

                transaction.set(
                    userRef,
                    { coins: updatedCoins, ...vipData },
                    { merge: true }
                );

                transaction.set(logRef, {
                    type: "vip_purchase",
                    uid,
                    vipLevel: plan.level,
                    vipName: plan.name,
                    coinsSpent: plan.price,
                    createdAt: dateValue()
                });
            });

            return res.json({
                success: true,
                message: `${plan.name} purchased successfully.`,
                vipLevel: plan.level,
                vipName: plan.name,
                vipLifetime: true,
                coinsSpent: plan.price,
                coins: updatedCoins
            });
        } catch (error) {
            console.error("VIP purchase error:", error);

            if (error.message === "VIP_ALREADY_OWNED") {
                return sendError(res, 400, "You already own this VIP level or a higher level.");
            }

            if (error.message === "INSUFFICIENT_COINS") {
                return sendError(res, 400, "Not enough coins.");
            }

            if (error.message === "INVALID_WALLET_BALANCE") {
                return sendError(res, 400, "Your wallet balance is invalid.");
            }

            return sendError(res, 500, "Unable to purchase VIP.");
        }
    }
);

// =====================================
// GET WALLET
// =====================================

app.get(
    "/wallet",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;

            const [userDoc, walletDoc] = await Promise.all([
                db.collection("users").doc(uid).get(),
                db.collection("wallets").doc(uid).get()
            ]);

            const user = userDoc.exists ? userDoc.data() : {};
            const wallet = walletDoc.exists ? walletDoc.data() : {};

            res.json({
                success: true,
                coins: Number(wallet.coins ?? user.coins ?? 0),
                diamonds: Number(wallet.diamonds ?? user.diamonds ?? 0),
                giftCoinsReceived: Number(
                    wallet.giftCoinsReceived ?? user.giftCoinsReceived ?? 0
                ),
                vipLevel: Math.max(
                    Number(user.vipLevel || 0),
                    Number(wallet.vipLevel || 0)
                )
            });
        } catch (error) {
            console.error("Wallet error:", error);
            return sendError(res, 500, "Unable to load wallet.");
        }
    }
);

// =====================================
// PROFILE STORE
// =====================================

app.get("/store", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const [userDoc, walletDoc] = await Promise.all([
            db.collection("users").doc(uid).get(),
            db.collection("wallets").doc(uid).get()
        ]);
        const user = userDoc.exists ? userDoc.data() : {};
        const wallet = walletDoc.exists ? walletDoc.data() : {};
        return res.json({
            success: true,
            items: PROFILE_STORE_ITEMS,
            coins: Number(wallet.coins ?? user.coins ?? 0),
            ownedItems: Array.isArray(user.ownedStoreItems) ? user.ownedStoreItems : [],
            equippedFrame: String(user.activeProfileFrame || "")
        });
    } catch (error) {
        console.error("Profile store load error:", error);
        return sendError(res, 500, "Unable to load the profile store.");
    }
});

app.post("/store/purchase", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const item = PROFILE_STORE_ITEMS.find(entry => entry.id === req.body?.itemId);
        if (!item) return sendError(res, 400, "Choose a valid store item.");

        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("wallets").doc(uid);
        const logRef = db.collection("admin_logs").doc();
        let updatedCoins = 0;

        await db.runTransaction(async transaction => {
            const [userDoc, walletDoc] = await Promise.all([
                transaction.get(userRef),
                transaction.get(walletRef)
            ]);
            const user = userDoc.exists ? userDoc.data() : {};
            const wallet = walletDoc.exists ? walletDoc.data() : {};
            const ownedItems = Array.isArray(user.ownedStoreItems) ? user.ownedStoreItems : [];
            if (ownedItems.includes(item.id)) throw new Error("STORE_ITEM_OWNED");

            const coins = Number(wallet.coins ?? user.coins ?? 0);
            if (!Number.isSafeInteger(coins) || coins < 0) throw new Error("INVALID_WALLET_BALANCE");
            if (coins < item.price) throw new Error("INSUFFICIENT_COINS");
            updatedCoins = coins - item.price;

            transaction.set(walletRef, { coins: updatedCoins, updatedAt: dateValue() }, { merge: true });
            transaction.set(userRef, {
                coins: updatedCoins,
                ownedStoreItems: [...ownedItems, item.id],
                updatedAt: dateValue()
            }, { merge: true });
            transaction.set(logRef, {
                type: "store_purchase",
                uid,
                itemId: item.id,
                itemName: item.name,
                coinsSpent: item.price,
                createdAt: dateValue()
            });
        });

        return res.json({ success: true, message: `${item.name} purchased.`, coins: updatedCoins });
    } catch (error) {
        console.error("Profile store purchase error:", error);
        if (error.message === "STORE_ITEM_OWNED") return sendError(res, 400, "You already own this item.");
        if (error.message === "INSUFFICIENT_COINS") return sendError(res, 400, "Not enough Xcoins.");
        if (error.message === "INVALID_WALLET_BALANCE") return sendError(res, 400, "Your wallet balance is invalid.");
        return sendError(res, 500, "Unable to purchase this item.");
    }
});

app.post("/store/equip", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const uid = req.user.uid;
        const item = PROFILE_STORE_ITEMS.find(entry => entry.id === req.body?.itemId && entry.kind === "frame");
        if (!item) return sendError(res, 400, "Choose a valid profile frame.");
        const userRef = db.collection("users").doc(uid);
        const userDoc = await userRef.get();
        const user = userDoc.exists ? userDoc.data() : {};
        const ownedItems = Array.isArray(user.ownedStoreItems) ? user.ownedStoreItems : [];
        if (!ownedItems.includes(item.id)) return sendError(res, 403, "Purchase this frame before equipping it.");
        await userRef.set({ activeProfileFrame: item.id, updatedAt: dateValue() }, { merge: true });
        return res.json({ success: true, equippedFrame: item.id, message: `${item.name} equipped.` });
    } catch (error) {
        console.error("Profile store equip error:", error);
        return sendError(res, 500, "Unable to equip this frame.");
    }
});

// =====================================
// SEND GIFT
// =====================================

app.post(
    "/gift",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const senderUid = req.user.uid;
            const { hostUid, sessionId, giftId, quantity = 1 } = req.body || {};

            if (
                !validUid(hostUid) ||
                !validText(giftId, 50) ||
                !Number.isInteger(quantity) ||
                quantity < 1 ||
                quantity > 100
            ) {
                return sendError(res, 400, "Invalid gift details.");
            }

            const gift = GIFTS.find(item => item.id === giftId);

            if (!gift) {
                return sendError(res, 404, "Gift not found.");
            }

            if (senderUid === hostUid) {
                return sendError(res, 400, "You cannot send gifts to yourself.");
            }

            const isAudioRoomGift = sessionId === `kk_audio_${hostUid}`;
            if (isAudioRoomGift) {
                const audioRoom = await db.collection("audio_rooms").doc(hostUid).get();
                if (!audioRoom.exists || audioRoom.get("status") !== "active" || (audioRoom.get("roomName") && audioRoom.get("roomName") !== sessionId)) {
                    return sendError(res, 409, "This audio room is not live.");
                }
            }

            const totalCoins = gift.price * quantity;

            const senderWallet = db.collection("wallets").doc(senderUid);
            const hostWallet = db.collection("wallets").doc(hostUid);
            const giftLog = db.collection("admin_logs").doc();

            await db.runTransaction(async transaction => {
                const [senderDoc, hostDoc] = await Promise.all([
                    transaction.get(senderWallet),
                    transaction.get(hostWallet)
                ]);

                const sender = senderDoc.exists ? senderDoc.data() : {};
                const host = hostDoc.exists ? hostDoc.data() : {};

                const currentCoins = Number(sender.coins || 0);

                if (currentCoins < totalCoins) {
                    throw new Error("INSUFFICIENT_COINS");
                }

                const earnedDiamonds = Math.floor(totalCoins * 0.30);

                transaction.set(
                    senderWallet,
                    {
                        coins: currentCoins - totalCoins,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(
                    hostWallet,
                    {
                        giftCoinsReceived:
                            Number(host.giftCoinsReceived || 0) + totalCoins,
                        diamonds:
                            Number(host.diamonds || 0) + earnedDiamonds,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(giftLog, {
                    type: "gift",
                    senderUid,
                    hostUid,
                    giftId,
                    giftName: gift.name,
                    giftEmoji: gift.emoji,
                    quantity,
                    coins: totalCoins,
                    diamonds: earnedDiamonds,
                    sessionId: sessionId || null,
                    createdAt: dateValue()
                });
            });

            const [senderProfile, hostProfile] = await Promise.all([
                db.collection("users").doc(senderUid).get(),
                db.collection("users").doc(hostUid).get()
            ]);
            const senderName = String((senderProfile.exists && (senderProfile.get("displayName") || senderProfile.get("name"))) || "A user").slice(0, 80);
            const hostName = String((hostProfile.exists && (hostProfile.get("displayName") || hostProfile.get("name"))) || "A user").slice(0, 80);
            if (isAudioRoomGift) {
                const giftLabel = quantity > 1 ? `${quantity} ${gift.name}s` : gift.name;
                await db.collection("audio_rooms").doc(hostUid).collection("events").add({
                    type: "gift",
                    senderUid,
                    senderName,
                    giftName: gift.name,
                    emoji: gift.emoji,
                    quantity,
                    displayText: `${senderName} sent ${giftLabel} ${gift.emoji}`,
                    createdAt: Date.now()
                }).catch(error => console.warn("Audio gift event broadcast failed:", error.message));
            }
            await Promise.all([
                recordInboxUpdate(hostUid, {
                    category: "events", type: "gift_received", title: "Gift received",
                    body: `${senderName} sent ${quantity} ${gift.name}${quantity > 1 ? "s" : ""}.`, actorUid: senderUid
                }),
                recordInboxUpdate(hostUid, {
                    category: "notifications", type: "gift_received", title: "New gift",
                    body: `${senderName} sent you ${quantity} ${gift.name}${quantity > 1 ? "s" : ""}.`, actorUid: senderUid
                }),
                recordInboxUpdate(senderUid, {
                    category: "events", type: "gift_sent", title: "Gift sent",
                    body: `You sent ${quantity} ${gift.name}${quantity > 1 ? "s" : ""} to ${hostName}.`, actorUid: hostUid
                })
            ].map(promise => promise.catch(error => console.warn("Gift Inbox update save failed:", error.message))));

            await sendPushNotification(
                hostUid,
                "You received a gift",
                `${senderName} sent you ${quantity} ${gift.name}${quantity > 1 ? "s" : ""}.`,
                { type: "gift_received", senderUid, giftId }
            ).catch(error => console.warn("Gift push failed:", error.message));

            res.json({
                success: true,
                message: "Gift sent successfully.",
                coinsSpent: totalCoins,
                diamondsEarned: Math.floor(totalCoins * 0.30)
            });
        } catch (error) {
            console.error("Gift error:", error);

            if (error.message === "INSUFFICIENT_COINS") {
                return sendError(res, 400, "Insufficient coins.");
            }

            return sendError(res, 500, "Unable to send gift.");
        }
    }
);

// =====================================
// RECHARGE REQUEST
// =====================================

app.post(
    "/recharge/request",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;

            const {
                amount,
                paymentMethod,
                transactionReference,
                screenshotUrl
            } = req.body || {};

            const coins = RECHARGE_PACKAGES[Number(amount)];

            if (!coins) {
                return sendError(res, 400, "Invalid recharge package.");
            }

            if (!validText(paymentMethod, 50)) {
                return sendError(res, 400, "Payment method is required.");
            }

            if (!validText(transactionReference, 150)) {
                return sendError(res, 400, "Transaction reference is required.");
            }

            const validCloudinaryScreenshot =
                CLOUDINARY_CLOUD_NAME &&
                screenshotUrl?.startsWith(
                    `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/`
                );
            const validLegacyImageKitScreenshot =
                IMAGEKIT_URL_ENDPOINT &&
                screenshotUrl?.startsWith(IMAGEKIT_URL_ENDPOINT);

            if (
                !validText(screenshotUrl, 1000) ||
                (!validCloudinaryScreenshot && !validLegacyImageKitScreenshot)
            ) {
                return sendError(res, 400, "A valid Cloudinary screenshot URL is required.");
            }

            const requestRef = await db.collection("recharge_requests").add({
                uid,
                amount: Number(amount),
                coins,
                paymentMethod: paymentMethod.trim(),
                transactionReference: transactionReference.trim(),
                screenshotUrl,
                status: "pending",
                createdAt: dateValue()
            });

            res.json({
                success: true,
                message: "Recharge request submitted. Waiting for admin approval.",
                requestId: requestRef.id,
                coins
            });
        } catch (error) {
            console.error("Recharge request error:", error);
            return sendError(res, 500, "Unable to submit recharge request.");
        }
    }
);

// =====================================
// MY RECHARGE REQUESTS
// =====================================

app.get(
    "/recharge/my-requests",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("recharge_requests")
                .where("uid", "==", req.user.uid)
                .limit(50)
                .get();

            res.json({
                success: true,
                requests: snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
            });
        } catch (error) {
            console.error("My recharge requests error:", error);
            return sendError(res, 500, "Unable to load recharge requests.");
        }
    }
);

// =====================================
// WITHDRAWAL REQUEST
// =====================================

app.post(
    "/withdrawal/request",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;

            const {
                withdrawalMethod,
                accountTitle,
                accountNumber,
                bankName
            } = req.body || {};

            if (
                !validText(withdrawalMethod, 50) ||
                !validText(accountTitle, 100) ||
                !validText(accountNumber, 100)
            ) {
                return sendError(res, 400, "Complete withdrawal details are required.");
            }

            const walletRef = db.collection("wallets").doc(uid);
            const walletDoc = await walletRef.get();
            const wallet = walletDoc.exists ? walletDoc.data() : {};

            if (Number(wallet.giftCoinsReceived || 0) < WITHDRAWAL_GIFT_COINS) {
                return sendError(
                    res,
                    400,
                    "You need 200,000 gift coins to unlock withdrawal."
                );
            }

            if (Number(wallet.diamonds || 0) < WITHDRAWAL_DIAMONDS) {
                return sendError(
                    res,
                    400,
                    "You need at least 60,000 diamonds to withdraw."
                );
            }

            const requestRef = await db.collection("withdrawal_requests").add({
                uid,
                withdrawalMethod: withdrawalMethod.trim(),
                accountTitle: accountTitle.trim(),
                accountNumber: accountNumber.trim(),
                bankName: typeof bankName === "string" ? bankName.trim() : "",
                diamonds: WITHDRAWAL_DIAMONDS,
                amount: WITHDRAWAL_AMOUNT,
                status: "pending",
                createdAt: dateValue()
            });

            res.json({
                success: true,
                message: "Withdrawal request submitted.",
                requestId: requestRef.id
            });
        } catch (error) {
            console.error("Withdrawal request error:", error);
            return sendError(res, 500, "Unable to submit withdrawal request.");
        }
    }
);

// =====================================
// MY WITHDRAWAL REQUESTS
// =====================================

app.get(
    "/withdrawal/my-requests",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("withdrawal_requests")
                .where("uid", "==", req.user.uid)
                .limit(50)
                .get();

            res.json({
                success: true,
                requests: snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
            });
        } catch (error) {
            console.error("My withdrawal requests error:", error);
            return sendError(res, 500, "Unable to load withdrawal requests.");
        }
    }
);

// // =====================================
// ADMIN SUMMARY
// =====================================

app.get(
    "/admin/summary",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const [
                usersSnapshot,
                walletsSnapshot,
                rechargeSnapshot,
                withdrawalSnapshot,
                sessionsSnapshot
            ] = await Promise.all([
                db.collection("users").get(),
                db.collection("wallets").get(),
                db.collection("recharge_requests").get(),
                db.collection("withdrawal_requests").get(),
                db.collection("live_sessions").get()
            ]);

            let totalCoins = 0;
            let totalDiamonds = 0;
            let totalGiftCoinsReceived = 0;

            walletsSnapshot.docs.forEach(doc => {
                const wallet = doc.data();

                totalCoins += Number(wallet.coins || 0);
                totalDiamonds += Number(wallet.diamonds || 0);
                totalGiftCoinsReceived += Number(
                    wallet.giftCoinsReceived || 0
                );
            });

            res.json({
                success: true,
                totalUsers: usersSnapshot.size,
                totalCoins,
                totalDiamonds,
                totalGiftCoinsReceived,
                totalRechargeRequests: rechargeSnapshot.size,
                totalWithdrawalRequests: withdrawalSnapshot.size,
                totalLiveSessions: sessionsSnapshot.size
            });

        } catch (error) {
            console.error("Admin summary error:", error);
            return sendError(res, 500, "Unable to load admin summary.");
        }
    }
);

// =====================================
// ADMIN USERS
// =====================================

app.get(
    "/admin/users",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const usersSnapshot = await db
                .collection("users")
                .limit(200)
                .get();

            const users = await Promise.all(
                usersSnapshot.docs.map(async doc => {
                    const walletDoc = await db
                        .collection("wallets")
                        .doc(doc.id)
                        .get();

                    const user = doc.data();
                    const wallet = walletDoc.exists
                        ? walletDoc.data()
                        : {};

                    return {
                        uid: doc.id,
                        ...user,
                        coins: Number(
                            wallet.coins ?? user.coins ?? 0
                        ),
                        diamonds: Number(
                            wallet.diamonds ?? user.diamonds ?? 0
                        ),
                        giftCoinsReceived: Number(
                            wallet.giftCoinsReceived ??
                            user.giftCoinsReceived ??
                            0
                        )
                    };
                })
            );

            res.json({
                success: true,
                users
            });

        } catch (error) {
            console.error("Admin users error:", error);
            return sendError(res, 500, "Unable to load users.");
        }
    }
);

// =====================================
// ADMIN ADD COINS
// =====================================

app.post(
    "/admin/users/:uid/coins",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const uid = req.params.uid;

            // Supports both "coins" and "amount"
            const coinsToAdd = Number(
                req.body?.coins ?? req.body?.amount
            );

            if (
                !validUid(uid) ||
                !Number.isSafeInteger(coinsToAdd) ||
                coinsToAdd <= 0
            ) {
                return sendError(
                    res,
                    400,
                    "Invalid user or coin amount."
                );
            }

            const userRef = db.collection("users").doc(uid);
            const walletRef = db.collection("wallets").doc(uid);

            let updatedCoins = 0;

            await db.runTransaction(async transaction => {
                const [userDoc, walletDoc] = await Promise.all([
                    transaction.get(userRef),
                    transaction.get(walletRef)
                ]);

                const user = userDoc.exists ? userDoc.data() : {};
                const wallet = walletDoc.exists ? walletDoc.data() : {};

                const currentCoins = Number(
                    wallet.coins ?? user.coins ?? 0
                );

                if (
                    !Number.isSafeInteger(currentCoins) ||
                    currentCoins < 0 ||
                    currentCoins + coinsToAdd > Number.MAX_SAFE_INTEGER
                ) {
                    throw new Error("INVALID_WALLET_BALANCE");
                }

                updatedCoins = currentCoins + coinsToAdd;

                transaction.set(
                    walletRef,
                    {
                        coins: updatedCoins,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(
                    userRef,
                    {
                        coins: updatedCoins,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(
                    db.collection("admin_logs").doc(),
                    {
                        type: "admin_add_coins",
                        uid,
                        coinsAdded: coinsToAdd,
                        adminUid: req.user.uid,
                        createdAt: dateValue()
                    }
                );
            });

            res.json({
                success: true,
                message: "Coins added successfully.",
                coinsAdded: coinsToAdd,
                totalCoins: updatedCoins
            });

        } catch (error) {
            console.error("Admin add coins error:", error);

            if (error.message === "INVALID_WALLET_BALANCE") {
                return sendError(res, 400, "Invalid wallet balance.");
            }

            return sendError(res, 500, "Unable to add coins.");
        }
    }
);

// =====================================
// ADMIN RECHARGES
// =====================================

app.get(
    "/admin/recharges",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("recharge_requests")
                .limit(200)
                .get();

            const requests = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            }));

            res.json({
                success: true,
                requests
            });

        } catch (error) {
            console.error("Admin recharges error:", error);
            return sendError(res, 500, "Unable to load recharge requests.");
        }
    }
);

// =====================================
// ADMIN RECHARGE DECISION
// =====================================

app.post(
    "/admin/recharges/:id/decision",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const requestId = req.params.id;
            const decision = req.body?.decision;

            if (!["approve", "reject"].includes(decision)) {
                return sendError(
                    res,
                    400,
                    "Decision must be approve or reject."
                );
            }

            const requestRef = db
                .collection("recharge_requests")
                .doc(requestId);

            await db.runTransaction(async transaction => {
                const requestDoc = await transaction.get(requestRef);

                if (!requestDoc.exists) {
                    throw new Error("REQUEST_NOT_FOUND");
                }

                const request = requestDoc.data();

                if (request.status !== "pending") {
                    throw new Error("REQUEST_ALREADY_PROCESSED");
                }

                let walletRef;
                let userRef;
                let wallet = {};
                let user = {};

                if (decision === "approve") {
                    if (!validUid(request.uid)) {
                        throw new Error("INVALID_REQUEST_UID");
                    }

                    walletRef = db.collection("wallets").doc(request.uid);
                    userRef = db.collection("users").doc(request.uid);

                    const [walletDoc, userDoc] = await Promise.all([
                        transaction.get(walletRef),
                        transaction.get(userRef)
                    ]);

                    wallet = walletDoc.exists ? walletDoc.data() : {};
                    user = userDoc.exists ? userDoc.data() : {};

                    const currentCoins = Number(
                        wallet.coins ?? user.coins ?? 0
                    );

                    const coins = Number(request.coins);

                    if (
                        !Number.isSafeInteger(currentCoins) ||
                        currentCoins < 0 ||
                        !Number.isSafeInteger(coins) ||
                        coins <= 0 ||
                        currentCoins + coins > Number.MAX_SAFE_INTEGER
                    ) {
                        throw new Error("INVALID_RECHARGE_AMOUNT");
                    }

                    const newBalance = currentCoins + coins;

                    transaction.set(
                        walletRef,
                        {
                            coins: newBalance,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.set(
                        userRef,
                        {
                            coins: newBalance,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );
                }

                transaction.update(requestRef, {
                    status: decision === "approve" ? "approved" : "rejected",
                    reviewedAt: dateValue(),
                    reviewedBy: req.user.uid
                });
            });

            res.json({
                success: true,
                message: `Recharge ${decision}d successfully.`
            });

        } catch (error) {
            console.error("Recharge decision error:", error);

            if (error.message === "REQUEST_NOT_FOUND") {
                return sendError(res, 404, "Recharge request not found.");
            }

            if (error.message === "REQUEST_ALREADY_PROCESSED") {
                return sendError(res, 400, "This request has already been processed.");
            }

            if (error.message === "INVALID_REQUEST_UID") {
                return sendError(res, 400, "Invalid recharge user.");
            }

            if (error.message === "INVALID_RECHARGE_AMOUNT") {
                return sendError(res, 400, "Invalid recharge amount or wallet balance.");
            }

            return sendError(res, 500, "Unable to process recharge request.");
        }
    }
);

// =====================================
// ADMIN WITHDRAWALS
// =====================================

app.get(
    "/admin/withdrawals",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("withdrawal_requests")
                .limit(200)
                .get();

            res.json({
                success: true,
                requests: snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
            });

        } catch (error) {
            console.error("Admin withdrawals error:", error);
            return sendError(res, 500, "Unable to load withdrawal requests.");
        }
    }
);

// =====================================
// ADMIN WITHDRAWAL DECISION
// =====================================

app.post(
    "/admin/withdrawals/:id/decision",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const requestId = req.params.id;
            const decision = req.body?.decision;

            if (!["approve", "reject"].includes(decision)) {
                return sendError(
                    res,
                    400,
                    "Decision must be approve or reject."
                );
            }

            const requestRef = db
                .collection("withdrawal_requests")
                .doc(requestId);

            await db.runTransaction(async transaction => {
                const requestDoc = await transaction.get(requestRef);

                if (!requestDoc.exists) {
                    throw new Error("REQUEST_NOT_FOUND");
                }

                const request = requestDoc.data();

                if (request.status !== "pending") {
                    throw new Error("REQUEST_ALREADY_PROCESSED");
                }

                if (!validUid(request.uid)) {
                    throw new Error("INVALID_REQUEST_UID");
                }

                if (decision === "approve") {
                    const walletRef = db
                        .collection("wallets")
                        .doc(request.uid);

                    const userRef = db
                        .collection("users")
                        .doc(request.uid);

                    const [walletDoc, userDoc] = await Promise.all([
                        transaction.get(walletRef),
                        transaction.get(userRef)
                    ]);

                    const wallet = walletDoc.exists
                        ? walletDoc.data()
                        : {};

                    const user = userDoc.exists
                        ? userDoc.data()
                        : {};

                    const currentDiamonds = Number(
                        wallet.diamonds ?? user.diamonds ?? 0
                    );

                    const diamondsToDeduct = Number(
                        request.diamonds || WITHDRAWAL_DIAMONDS
                    );

                    if (
                        !Number.isSafeInteger(currentDiamonds) ||
                        !Number.isSafeInteger(diamondsToDeduct) ||
                        diamondsToDeduct !== WITHDRAWAL_DIAMONDS ||
                        currentDiamonds < diamondsToDeduct
                    ) {
                        throw new Error("INSUFFICIENT_DIAMONDS");
                    }

                    const newDiamonds =
                        currentDiamonds - diamondsToDeduct;

                    transaction.set(
                        walletRef,
                        {
                            diamonds: newDiamonds,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.set(
                        userRef,
                        {
                            diamonds: newDiamonds,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );
                }

                // Rejection does not deduct diamonds.
                transaction.update(requestRef, {
                    status: decision === "approve" ? "approved" : "rejected",
                    reviewedAt: dateValue(),
                    reviewedBy: req.user.uid,
                    diamondsDeducted:
                        decision === "approve" ? WITHDRAWAL_DIAMONDS : 0
                });

                transaction.set(
                    db.collection("admin_logs").doc(),
                    {
                        type: "withdrawal_decision",
                        requestId,
                        uid: request.uid,
                        decision,
                        diamondsDeducted:
                            decision === "approve" ? WITHDRAWAL_DIAMONDS : 0,
                        adminUid: req.user.uid,
                        createdAt: dateValue()
                    }
                );
            });

            res.json({
                success: true,
                message: decision === "approve"
                    ? "Withdrawal approved. 60,000 diamonds deducted."
                    : "Withdrawal rejected. No diamonds deducted.",
                diamondsDeducted:
                    decision === "approve" ? WITHDRAWAL_DIAMONDS : 0
            });

        } catch (error) {
            console.error("Withdrawal decision error:", error);

            if (error.message === "REQUEST_NOT_FOUND") {
                return sendError(res, 404, "Withdrawal request not found.");
            }

            if (error.message === "REQUEST_ALREADY_PROCESSED") {
                return sendError(res, 400, "This request has already been processed.");
            }

            if (error.message === "INVALID_REQUEST_UID") {
                return sendError(res, 400, "Invalid withdrawal user.");
            }

            if (error.message === "INSUFFICIENT_DIAMONDS") {
                return sendError(
                    res,
                    400,
                    "User does not have enough diamonds for this withdrawal."
                );
            }

            return sendError(res, 500, "Unable to process withdrawal request.");
        }
    }
);

// =====================================
// ADMIN LIVE SESSIONS
// =====================================

app.get(
    "/admin/live-sessions",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("live_sessions")
                .limit(200)
                .get();

            res.json({
                success: true,
                sessions: snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
            });

        } catch (error) {
            console.error("Admin live sessions error:", error);
            return sendError(res, 500, "Unable to load live sessions.");
        }
    }
);

// =====================================
// ADMIN GIFT HISTORY
// =====================================

// A signed-in user may view gifts received by their own account only.
app.get(
    "/profile/gifts",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;
            const snapshot = await db
                .collection("admin_logs")
                .where("hostUid", "==", uid)
                .limit(500)
                .get();

            const gifts = snapshot.docs
                .map(doc => {
                    const data = doc.data();
                    if (data.type !== "gift") return null;
                    const giftInfo = GIFTS.find(item => item.id === data.giftId) || {};
                    const createdAt = data.createdAt?.toDate
                        ? data.createdAt.toDate().toISOString()
                        : null;

                    return {
                        id: doc.id,
                        giftId: data.giftId || "",
                        giftName: data.giftName || giftInfo.name || "Gift",
                        giftEmoji: data.giftEmoji || giftInfo.emoji || "🎁",
                        senderUid: data.senderUid || "",
                        quantity: Number(data.quantity || 1),
                        coins: Number(data.coins || 0),
                        diamonds: Number(data.diamonds || 0),
                        createdAt,
                        sortTime: createdAt ? Date.parse(createdAt) : 0
                    };
                })
                .filter(Boolean)
                .sort((a, b) => b.sortTime - a.sortTime)
                .map(({ sortTime, ...gift }) => gift);

            const total = gifts.reduce((sum, gift) => sum + gift.quantity, 0);
            return res.json({ success: true, gifts, total });
        } catch (error) {
            console.error("Profile gift gallery error:", error);
            return sendError(res, 500, "Unable to load your gift gallery.");
        }
    }
);

// Record one latest visit per visitor and allow users to read their own visitor list.
app.post(
    "/profile/visit/:targetUid",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const visitorUid = req.user.uid;
            const targetUid = req.params.targetUid;
            if (!validUid(targetUid) || targetUid === visitorUid) {
                return sendError(res, 400, "Invalid profile to visit.");
            }

            const [targetDoc, visitorDoc] = await Promise.all([
                db.collection("users").doc(targetUid).get(),
                db.collection("users").doc(visitorUid).get()
            ]);
            if (!targetDoc.exists) return sendError(res, 404, "This user profile was not found.");

            const target = targetDoc.data() || {};
            const visitor = visitorDoc.exists ? visitorDoc.data() || {} : {};
            const visitorName = String(visitor.displayName || visitor.name || req.user.name || "KK Live User").slice(0, 80);
            const visitorPhoto = String(visitor.photoUrl || visitor.avatarUrl || "").slice(0, 500);
            const visitorCountry = String(visitor.country || "").slice(0, 80);

            const visitorRef = db.collection("users").doc(targetUid)
                .collection("visitors").doc(visitorUid);
            const previousVisit = await visitorRef.get();
            const lastVisitDate = previousVisit.exists
                ? previousVisit.get("visitedAt")?.toDate?.()
                : null;
            const shouldNotifyVisit = !lastVisitDate || Date.now() - lastVisitDate.getTime() >= 24 * 60 * 60 * 1000;

            await visitorRef.set({
                    visitorUid,
                    visitorName,
                    visitorPhoto,
                    visitorCountry,
                    visitedAt: dateValue()
                }, { merge: true });

            await recordInboxUpdate(targetUid, {
                category: "events", type: "profile_visit", title: "New profile visitor",
                body: `${visitorName} visited your profile.`, actorUid: visitorUid
            }).catch(error => console.warn("Visitor event save failed:", error.message));

            if (shouldNotifyVisit) {
                await sendPushNotification(
                    targetUid,
                    "New profile visitor",
                    `${visitorName} visited your profile.`,
                    { type: "profile_visit", visitorUid }
                ).catch(error => console.warn("Visitor push failed:", error.message));
            }

            return res.json({
                success: true,
                profile: {
                    uid: targetUid,
                    name: String(target.displayName || target.name || "KK Live User").slice(0, 80),
                    country: String(target.country || "").slice(0, 80),
                    photoUrl: String(target.photoUrl || target.avatarUrl || "").slice(0, 500),
                    vipLevel: Number(target.vipLevel || 0)
                }
            });
        } catch (error) {
            console.error("Profile visit error:", error);
            return sendError(res, 500, "Could not open this profile.");
        }
    }
);

app.get(
    "/profile/visitors",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const snapshot = await db.collection("users").doc(req.user.uid)
                .collection("visitors").orderBy("visitedAt", "desc").limit(100).get();
            const visitors = snapshot.docs.map(doc => {
                const data = doc.data() || {};
                const visitedAt = data.visitedAt?.toDate
                    ? data.visitedAt.toDate().toISOString()
                    : null;
                return {
                    uid: data.visitorUid || doc.id,
                    name: data.visitorName || "KK Live User",
                    country: data.visitorCountry || "",
                    photoUrl: data.visitorPhoto || "",
                    visitedAt
                };
            });
            return res.json({ success: true, visitors, visitorsCount: visitors.length });
        } catch (error) {
            console.error("Profile visitors error:", error);
            return sendError(res, 500, "Unable to load your visitors.");
        }
    }
);

app.get("/leaderboard/weekly-stars", authenticateUser, requireFirebase, async (req, res) => {
    try {
        const now = new Date();
        const weekStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));

        const snapshot = await db.collection("admin_logs")
            .where("type", "==", "gift")
            .limit(2000)
            .get();
        const scores = new Map();
        for (const doc of snapshot.docs) {
            const data = doc.data() || {};
            const createdAt = data.createdAt?.toDate ? data.createdAt.toDate() : null;
            const hostUid = data.hostUid || "";
            if (!createdAt || createdAt < weekStart || !validUid(hostUid)) continue;
            const current = scores.get(hostUid) || { uid: hostUid, score: 0, gifts: 0 };
            current.score += Number(data.coins || 0);
            current.gifts += Number(data.quantity || 1);
            scores.set(hostUid, current);
        }

        const top = [...scores.values()]
            .sort((a, b) => b.score - a.score || b.gifts - a.gifts)
            .slice(0, 100);
        const leaderboard = await Promise.all(top.map(async (entry, index) => {
            const userDoc = await db.collection("users").doc(entry.uid).get();
            const user = userDoc.exists ? userDoc.data() || {} : {};
            return {
                rank: index + 1,
                uid: entry.uid,
                name: String(user.displayName || user.name || "KK Live User").slice(0, 80),
                photoUrl: String(user.photoUrl || user.avatarUrl || "").slice(0, 500),
                score: entry.score,
                gifts: entry.gifts
            };
        }));
        return res.json({
            success: true,
            weekStartsAt: weekStart.toISOString(),
            weeklyStars: leaderboard
        });
    } catch (error) {
        console.error("Weekly Star leaderboard error:", error);
        return sendError(res, 500, "Unable to load the Weekly Star leaderboard.");
    }
});

app.get(
    "/admin/gifts",
    authenticateUser,
    requireFirebase,
    adminOnly,
    async (req, res) => {
        try {
            const snapshot = await db
                .collection("admin_logs")
                .where("type", "==", "gift")
                .limit(200)
                .get();

            const gifts = snapshot.docs.map(doc => {
                const data = doc.data();

                const giftInfo = GIFTS.find(
                    gift => gift.id === data.giftId
                ) || {};

                return {
                    id: doc.id,
                    giftId: data.giftId || "",
                    giftName: data.giftName || giftInfo.name || "Gift",
                    giftEmoji: data.giftEmoji || giftInfo.emoji || "🎁",
                    senderUid: data.senderUid || "",
                    hostUid: data.hostUid || "",
                    receiverUid: data.hostUid || "",
                    quantity: Number(data.quantity || 1),
                    coins: Number(data.coins || 0),
                    diamonds: Number(data.diamonds || 0),
                    sessionId: data.sessionId || "",
                    createdAt: data.createdAt || null
                };
            });

            res.json({
                success: true,
                gifts
            });

        } catch (error) {
            console.error("Admin gift history error:", error);
            return sendError(res, 500, "Unable to load gift history.");
        }
    }
);

// =====================================
// RELATIONSHIP CARDS
// =====================================

const RELATIONSHIP_CARDS = [
    {
        id: "cp",
        name: "CP Card",
        emoji: "💑",
        price: 8000,
        frame: "CP_FRAME"
    },
    {
        id: "best_friend",
        name: "Best Friend Card",
        emoji: "👫",
        price: 8000,
        frame: "BEST_FRIEND_FRAME"
    },
    {
        id: "good_friend",
        name: "Good Friend Card",
        emoji: "🤝",
        price: 8000,
        frame: "GOOD_FRIEND_FRAME"
    },
    {
        id: "game_friend",
        name: "Game Friend Card",
        emoji: "🎮",
        price: 8000,
        frame: "GAME_FRIEND_FRAME"
    }
];

// =====================================
// GET RELATIONSHIP CARDS
// =====================================

app.get(
    "/relationship/cards",
    authenticateUser,
    requireFirebase,
    (req, res) => {
        res.json({
            success: true,
            cards: RELATIONSHIP_CARDS
        });
    }
);

// =====================================
// SEND RELATIONSHIP REQUEST
// =====================================

app.post(
    "/relationship/send",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const senderUid = req.user.uid;
            const { receiverUid, cardId } = req.body || {};

            const card = RELATIONSHIP_CARDS.find(
                item => item.id === cardId
            );

            if (!validUid(receiverUid) || !card) {
                return sendError(res, 400, "Invalid relationship details.");
            }

            if (senderUid === receiverUid) {
                return sendError(res, 400, "You cannot send a card to yourself.");
            }

            const senderRef = db.collection("users").doc(senderUid);
            const receiverRef = db.collection("users").doc(receiverUid);
            const walletRef = db.collection("wallets").doc(senderUid);
            const requestRef = db.collection("relationship_requests").doc();
            let senderDisplayName = "User";
            let receiverDisplayName = "User";

            await db.runTransaction(async transaction => {
                const [
                    senderDoc,
                    receiverDoc,
                    walletDoc
                ] = await Promise.all([
                    transaction.get(senderRef),
                    transaction.get(receiverRef),
                    transaction.get(walletRef)
                ]);

                if (!receiverDoc.exists) {
                    throw new Error("RECEIVER_NOT_FOUND");
                }

                const sender = senderDoc.exists ? senderDoc.data() : {};
                const receiver = receiverDoc.data();
                senderDisplayName = sender.name || sender.username || "User";
                receiverDisplayName = receiver.name || receiver.username || "User";
                const wallet = walletDoc.exists ? walletDoc.data() : {};

                if (
                    sender.relationshipStatus === "active" ||
                    receiver.relationshipStatus === "active"
                ) {
                    throw new Error("ALREADY_IN_RELATIONSHIP");
                }

                const coins = Number(
                    wallet.coins ?? sender.coins ?? 0
                );

                if (
                    !Number.isSafeInteger(coins) ||
                    coins < card.price
                ) {
                    throw new Error("INSUFFICIENT_COINS");
                }

                const newBalance = coins - card.price;

                transaction.set(
                    walletRef,
                    {
                        coins: newBalance,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(
                    senderRef,
                    {
                        coins: newBalance,
                        updatedAt: dateValue()
                    },
                    { merge: true }
                );

                transaction.set(requestRef, {
                    senderUid,
                    senderName: sender.name || sender.username || "User",
                    receiverUid,
                    receiverName: receiver.name || receiver.username || "User",
                    cardId: card.id,
                    cardName: card.name,
                    cardEmoji: card.emoji,
                    cardFrame: card.frame,
                    price: card.price,
                    status: "pending",
                    createdAt: dateValue()
                });
            });

            await Promise.all([
                recordInboxUpdate(receiverUid, {
                    category: "notifications", type: "friend_request", title: "New friend request",
                    body: `${senderDisplayName} sent you a relationship request.`, actorUid: senderUid
                }),
                recordInboxUpdate(receiverUid, {
                    category: "events", type: "friend_request", title: "Relationship request received",
                    body: `${senderDisplayName} sent you a ${card.name} request.`, actorUid: senderUid
                }),
                recordInboxUpdate(senderUid, {
                    category: "events", type: "friend_request_sent", title: "Request sent",
                    body: `Your ${card.name} request was sent to ${receiverDisplayName}.`, actorUid: receiverUid
                })
            ].map(promise => promise.catch(error => console.warn("Relationship Inbox update save failed:", error.message))));

            await sendPushNotification(
                receiverUid,
                "New friend request",
                `${senderDisplayName} sent you a ${card.name} request. Open K.K Live to respond.`,
                { type: "friend_request", senderUid, requestId: requestRef.id }
            ).catch(error => console.warn("Friend request push failed:", error.message));

            res.json({
                success: true,
                message: "Relationship request sent.",
                requestId: requestRef.id,
                coinsDeducted: 8000
            });

        } catch (error) {
            console.error("Relationship send error:", error);

            if (error.message === "RECEIVER_NOT_FOUND") {
                return sendError(res, 404, "Receiver not found.");
            }

            if (error.message === "ALREADY_IN_RELATIONSHIP") {
                return sendError(
                    res,
                    400,
                    "One user already has an active relationship."
                );
            }

            if (error.message === "INSUFFICIENT_COINS") {
                return sendError(res, 400, "You need 8,000 coins.");
            }

            return sendError(
                res,
                500,
                "Unable to send relationship request."
            );
        }
    }
);

// =====================================
// GET INCOMING AND OUTGOING REQUESTS
// =====================================

app.get(
    "/relationship/requests",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;

            const [
                incomingSnapshot,
                outgoingSnapshot
            ] = await Promise.all([
                db.collection("relationship_requests")
                    .where("receiverUid", "==", uid)
                    .limit(100)
                    .get(),

                db.collection("relationship_requests")
                    .where("senderUid", "==", uid)
                    .limit(100)
                    .get()
            ]);

            res.json({
                success: true,

                incoming: incomingSnapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                })),

                outgoing: outgoingSnapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
            });

        } catch (error) {
            console.error("Relationship requests error:", error);
            return sendError(res, 500, "Unable to load relationship requests.");
        }
    }
);

// =====================================
// ACCEPT OR REJECT RELATIONSHIP REQUEST
// =====================================

app.post(
    "/relationship/:requestId/decision",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const uid = req.user.uid;
            const requestId = req.params.requestId;
            const decision = req.body?.decision;

            if (!["accept", "reject"].includes(decision)) {
                return sendError(
                    res,
                    400,
                    "Decision must be accept or reject."
                );
            }

            const requestRef = db
                .collection("relationship_requests")
                .doc(requestId);

            await db.runTransaction(async transaction => {
                const requestDoc = await transaction.get(requestRef);

                if (!requestDoc.exists) {
                    throw new Error("REQUEST_NOT_FOUND");
                }

                const request = requestDoc.data();

                if (request.receiverUid !== uid) {
                    throw new Error("NOT_RECEIVER");
                }

                if (request.status !== "pending") {
                    throw new Error("ALREADY_PROCESSED");
                }

                const senderRef = db.collection("users").doc(request.senderUid);
                const receiverRef = db.collection("users").doc(uid);

                const senderWalletRef = db.collection("wallets").doc(request.senderUid);
                const receiverWalletRef = db.collection("wallets").doc(uid);

                const [
                    senderDoc,
                    receiverDoc,
                    senderWalletDoc,
                    receiverWalletDoc
                ] = await Promise.all([
                    transaction.get(senderRef),
                    transaction.get(receiverRef),
                    transaction.get(senderWalletRef),
                    transaction.get(receiverWalletRef)
                ]);

                if (!senderDoc.exists || !receiverDoc.exists) {
                    throw new Error("USER_NOT_FOUND");
                }

                const sender = senderDoc.data();
                const receiver = receiverDoc.data();

                const senderWallet = senderWalletDoc.exists
                    ? senderWalletDoc.data()
                    : {};

                const receiverWallet = receiverWalletDoc.exists
                    ? receiverWalletDoc.data()
                    : {};

                if (decision === "accept") {
                    if (
                        sender.relationshipStatus === "active" ||
                        receiver.relationshipStatus === "active"
                    ) {
                        throw new Error("ALREADY_IN_RELATIONSHIP");
                    }

                    const relationshipRef = db
                        .collection("relationships")
                        .doc();

                    const relationshipSince =
                        admin.firestore.Timestamp.now();

                    const receiverCoins = Number(
                        receiverWallet.coins ?? receiver.coins ?? 0
                    );

                    if (
                        !Number.isSafeInteger(receiverCoins) ||
                        receiverCoins < 0 ||
                        receiverCoins + 4000 > Number.MAX_SAFE_INTEGER
                    ) {
                        throw new Error("INVALID_RECEIVER_BALANCE");
                    }

                    const newReceiverCoins = receiverCoins + 4000;

                    transaction.set(relationshipRef, {
                        senderUid: request.senderUid,
                        senderName: request.senderName,
                        receiverUid: uid,
                        receiverName: request.receiverName,
                        cardId: request.cardId,
                        cardName: request.cardName,
                        cardFrame: request.cardFrame,
                        status: "active",
                        createdAt: dateValue()
                    });

                    // Sender profile frame
                    transaction.set(
                        senderRef,
                        {
                            relationshipId: relationshipRef.id,
                            relationshipType: request.cardId,
                            relationshipFrame: request.cardFrame,
                            relationshipPartnerUid: uid,
                            relationshipPartnerName:
                                receiver.name || receiver.username || "User",
                            relationshipStatus: "active",
                            relationshipSince,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    // Receiver profile frame and 4,000 coins
                    transaction.set(
                        receiverRef,
                        {
                            relationshipId: relationshipRef.id,
                            relationshipType: request.cardId,
                            relationshipFrame: request.cardFrame,
                            relationshipPartnerUid: request.senderUid,
                            relationshipPartnerName:
                                sender.name || sender.username || "User",
                            relationshipStatus: "active",
                            relationshipSince,
                            coins: newReceiverCoins,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.set(
                        receiverWalletRef,
                        {
                            coins: newReceiverCoins,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.update(requestRef, {
                        status: "accepted",
                        relationshipId: relationshipRef.id,
                        decidedAt: dateValue()
                    });

                } else {
                    // Rejection: sender gets only 4,000 coins back.
                    const senderCoins = Number(
                        senderWallet.coins ?? sender.coins ?? 0
                    );

                    if (
                        !Number.isSafeInteger(senderCoins) ||
                        senderCoins < 0 ||
                        senderCoins + 4000 > Number.MAX_SAFE_INTEGER
                    ) {
                        throw new Error("INVALID_SENDER_BALANCE");
                    }

                    const refundBalance = senderCoins + 4000;

                    transaction.set(
                        senderWalletRef,
                        {
                            coins: refundBalance,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.set(
                        senderRef,
                        {
                            coins: refundBalance,
                            updatedAt: dateValue()
                        },
                        { merge: true }
                    );

                    transaction.update(requestRef, {
                        status: "rejected",
                        decidedAt: dateValue(),
                        senderRefund: 4000
                    });
                }
            });

            const completedRequestDoc = await requestRef.get();
            const completedRequest = completedRequestDoc.exists ? completedRequestDoc.data() : {};
            const senderName = String(completedRequest.senderName || "A user").slice(0, 80);
            const cardName = String(completedRequest.cardName || "relationship").slice(0, 80);
            const resultWord = decision === "accept" ? "accepted" : "declined";
            await Promise.all([
                recordInboxUpdate(completedRequest.senderUid, {
                    category: "events", type: `friend_request_${decision}`, title: `Request ${resultWord}`,
                    body: `${completedRequest.receiverName || "The user"} ${resultWord} your ${cardName} request.`, actorUid: uid
                }),
                recordInboxUpdate(completedRequest.senderUid, {
                    category: "notifications", type: `friend_request_${decision}`, title: `Request ${resultWord}`,
                    body: `${completedRequest.receiverName || "The user"} ${resultWord} your relationship request.`, actorUid: uid
                }),
                recordInboxUpdate(uid, {
                    category: "events", type: `friend_request_${decision}`, title: `Request ${resultWord}`,
                    body: `You ${resultWord} ${senderName}'s ${cardName} request.`, actorUid: completedRequest.senderUid
                })
            ].map(promise => promise.catch(error => console.warn("Relationship decision update save failed:", error.message))));

            res.json({
                success: true,
                message: decision === "accept"
                    ? "Relationship accepted. Receiver received 4,000 coins."
                    : "Request rejected. Sender received 4,000 coins refund."
            });

        } catch (error) {
            console.error("Relationship decision error:", error);

            if (error.message === "REQUEST_NOT_FOUND") {
                return sendError(res, 404, "Request not found.");
            }

            if (error.message === "NOT_RECEIVER") {
                return sendError(res, 403, "Only receiver can decide.");
            }

            if (error.message === "ALREADY_PROCESSED") {
                return sendError(res, 400, "Request already processed.");
            }

            if (error.message === "USER_NOT_FOUND") {
                return sendError(res, 404, "User not found.");
            }

            if (error.message === "ALREADY_IN_RELATIONSHIP") {
                return sendError(
                    res,
                    400,
                    "User already has an active relationship."
                );
            }

            if (
                error.message === "INVALID_RECEIVER_BALANCE" ||
                error.message === "INVALID_SENDER_BALANCE"
            ) {
                return sendError(res, 400, "Invalid wallet balance.");
            }

            return sendError(
                res,
                500,
                "Unable to process relationship request."
            );
        }
    }
);

// =====================================
// GET MY ACTIVE RELATIONSHIP
// =====================================

app.get(
    "/relationship/my",
    authenticateUser,
    requireFirebase,
    async (req, res) => {
        try {
            const userDoc = await db
                .collection("users")
                .doc(req.user.uid)
                .get();

            const user = userDoc.exists ? userDoc.data() : {};

            res.json({
                success: true,

                relationship:
                    user.relationshipStatus === "active"
                        ? {
                            relationshipId: user.relationshipId || null,
                            relationshipType: user.relationshipType || null,
                            relationshipFrame: user.relationshipFrame || null,
                            relationshipPartnerUid:
                                user.relationshipPartnerUid || null,
                            relationshipPartnerName:
                                user.relationshipPartnerName || null,
                            relationshipSince:
                                user.relationshipSince || null,
                            relationshipStatus: "active"
                        }
                        : null
            });

        } catch (error) {
            console.error("My relationship error:", error);
            return sendError(res, 500, "Unable to load relationship.");
        }
    }
);

// =====================================// =====================================
// IMAGEKIT AUTHENTICATION CHECK
// =====================================

app.get("/imagekit-check", async (req, res) => {
    try {
        const privateKey = process.env.IMAGEKIT_PRIVATE_KEY?.trim();

        if (!privateKey) {
            return res.status(500).json({
                success: false,
                message: "ImageKit private key is missing."
            });
        }

        const credentials = Buffer
            .from(`${privateKey}:`)
            .toString("base64");

        const response = await fetch(
            "https://api.imagekit.io/v1/files?limit=1",
            {
                method: "GET",
                headers: {
                    Authorization: `Basic ${credentials}`
                }
            }
        );

        const responseText = await response.text();

        let providerData = {};
        try {
            providerData = JSON.parse(responseText);
        } catch {
            providerData = {};
        }

        return res.status(200).json({
            success: response.ok,
            imagekitStatus: response.status,
            message: response.ok
                ? "ImageKit authentication successful."
                : providerData.message || providerData.help || "ImageKit authentication failed."
        });

    } catch (error) {
        console.error("ImageKit check error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Unable to connect to ImageKit."
        });
    }
});
// UNKNOWN ROUTE
// =====================================

app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found."
    });
});

// =====================================
// ERROR HANDLER
// =====================================

app.use((error, req, res, next) => {
    console.error("Server error:", error);

    if (res.headersSent) {
        return next(error);
    }

    res.status(error.status || 500).json({
        success: false,
        message: error.message || "Internal server error."
    });
});

// =====================================
// EXPORT APP FOR VERCEL
// =====================================

registerAudioRoomRoutes(app, {
    authenticateUser,
    requireFirebase,
    db,
    livekitUrl: LIVEKIT_URL,
    livekitApiKey: LIVEKIT_API_KEY,
    livekitApiSecret: LIVEKIT_API_SECRET,
    sendError
});
export default app;
