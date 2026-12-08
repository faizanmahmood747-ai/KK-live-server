import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";

const validUid = value => typeof value === "string" && value.length >= 5 && value.length <= 150;
const safeList = value => Array.isArray(value) ? [...new Set(value.filter(item => validUid(item)))] : [];
const roomRefFor = (db, ownerUid) => db.collection("audio_rooms").doc(ownerUid);
const hashRoomPassword = (password, salt) => scryptSync(password, salt, 64).toString("hex");

function matchesRoomPassword(password, room) {
    if (typeof password !== "string" || typeof room.passwordHash !== "string" || typeof room.passwordSalt !== "string") return false;
    const expected = Buffer.from(room.passwordHash, "hex");
    const actual = Buffer.from(hashRoomPassword(password, room.passwordSalt), "hex");
    return expected.length === actual.length && expected.length > 0 && timingSafeEqual(expected, actual);
}

function setMembership(room, field, uid, include) {
    const values = new Set(safeList(room[field]));
    if (include) values.add(uid); else values.delete(uid);
    return [...values];
}

export function registerAudioRoomRoutes(app, {
    authenticateUser, requireFirebase, db, livekitUrl, livekitApiKey, livekitApiSecret, sendError
}) {
    const roomService = livekitUrl && livekitApiKey && livekitApiSecret
        ? new RoomServiceClient(livekitUrl, livekitApiKey, livekitApiSecret)
        : null;

    app.get("/audio-room/info/:ownerUid", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { ownerUid } = req.params;
            if (!validUid(ownerUid)) return sendError(res, 400, "Invalid audio room.");
            const snapshot = await roomRefFor(db, ownerUid).get();
            if (!snapshot.exists) return sendError(res, 404, "Audio room not found.");
            const room = snapshot.data() || {};
            if (room.ownerUid && room.ownerUid !== ownerUid) return sendError(res, 404, "Audio room not found.");
            const uid = req.user.uid;
            const invited = uid === ownerUid || ["invitedUids", "approvedSpeakers", "coHostUids", "moderatorUids"].some(key => safeList(room[key]).includes(uid));
            return res.json({
                success: true,
                ownerUid,
                ownerName: String(room.ownerName || "K.K Host").slice(0, 80),
                ownerPhotoUrl: String(room.ownerPhotoUrl || "").slice(0, 2048),
                roomName: String(room.roomName || `kk_audio_${ownerUid}`),
                title: String(room.title || "K.K Audio Room").slice(0, 100),
                category: String(room.category || "Online Party").slice(0, 60),
                description: String(room.description || "").slice(0, 180),
                announcement: String(room.announcement || "").slice(0, 180),
                visibility: room.visibility === "private" ? "private" : "public",
                passwordProtected: room.passwordProtected === true,
                seatsLocked: room.seatsLocked === true,
                seatLayout: [2, 4, 6, 9, 12].includes(Number(room.seatLayout)) ? Number(room.seatLayout) : 6,
                coverUrl: String(room.coverUrl || "").slice(0, 2048),
                theme: String(room.theme || "gold").slice(0, 30),
                vipLevel: Number(room.vipLevel || 0),
                status: String(room.status || "inactive"),
                invited
            });
        } catch (error) {
            console.error("Audio room info error:", error.message);
            return sendError(res, 500, "Unable to load audio room.");
        }
    });

    app.post("/audio-room/token", authenticateUser, requireFirebase, async (req, res) => {
        try {
            if (!livekitUrl || !livekitApiKey || !livekitApiSecret) return sendError(res, 500, "LiveKit is not configured.");
            const roomName = req.body?.room;
            if (typeof roomName !== "string" || !roomName.startsWith("kk_audio_")) return sendError(res, 400, "Invalid audio room.");
            const ownerUid = roomName.slice("kk_audio_".length);
            if (!validUid(ownerUid) || roomName !== `kk_audio_${ownerUid}`) return sendError(res, 400, "Invalid audio room.");
            const snapshot = await roomRefFor(db, ownerUid).get();
            if (!snapshot.exists) return sendError(res, 404, "Audio room not found.");
            const room = snapshot.data() || {};
            const uid = req.user.uid;
            if (room.status !== "active" || (room.roomName && room.roomName !== roomName)) return sendError(res, 409, "This audio room is not live.");
            if (safeList(room.bannedUids).includes(uid) || safeList(room.removedUids).includes(uid)) return sendError(res, 403, "You cannot join this audio room.");
            const invited = uid === ownerUid || ["invitedUids", "approvedSpeakers", "coHostUids", "moderatorUids"].some(key => safeList(room[key]).includes(uid));
            if ((room.visibility === "private" || room.passwordProtected === true) && !invited && !(room.passwordProtected === true && matchesRoomPassword(req.body?.password, room))) {
                return sendError(res, 403, "A valid room invitation or password is required.");
            }
            const muted = safeList(room.mutedUids).includes(uid);
            const canPublish = uid === ownerUid || (!muted && safeList(room.approvedSpeakers).includes(uid));
            const token = new AccessToken(livekitApiKey, livekitApiSecret, { identity: uid, ttl: "1h" });
            token.addGrant({
                roomJoin: true,
                room: roomName,
                canPublish,
                canPublishSources: canPublish ? [TrackSource.MICROPHONE] : [],
                canSubscribe: true,
                canPublishData: true
            });
            return res.json({ success: true, token: await token.toJwt(), url: livekitUrl, room: roomName, canPublish });
        } catch (error) {
            console.error("Audio room token error:", error.message);
            return sendError(res, 500, "Unable to create audio room token.");
        }
    });

    app.post("/audio-room/password", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { ownerUid, password } = req.body || {};
            if (!validUid(ownerUid) || typeof password !== "string" || password.length < 8 || password.length > 64) return sendError(res, 400, "Use a room password between 8 and 64 characters.");
            if (req.user.uid !== ownerUid) return sendError(res, 403, "Only the room host can change its password.");
            const salt = randomBytes(16).toString("hex");
            const passwordHash = hashRoomPassword(password, salt);
            await roomRefFor(db, ownerUid).set({ passwordSalt: salt, passwordHash, passwordProtected: true, updatedAt: Date.now() }, { merge: true });
            return res.json({ success: true, passwordProtected: true });
        } catch (error) {
            console.error("Audio room password error:", error.message);
            return sendError(res, 500, "Unable to update room password.");
        }
    });

    app.post("/audio-room/speakers", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { ownerUid, targetUid, action, role = "speaker" } = req.body || {};
            if (!validUid(ownerUid) || !validUid(targetUid) || !["request", "invite", "accept", "reject"].includes(action)) return sendError(res, 400, "Invalid speaker request.");
            const uid = req.user.uid;
            let result;
            await db.runTransaction(async transaction => {
                const ref = roomRefFor(db, ownerUid);
                const snapshot = await transaction.get(ref);
                if (!snapshot.exists) throw new Error("ROOM_NOT_FOUND");
                const room = snapshot.data() || {};
                if (room.status !== "active") throw new Error("ROOM_NOT_ACTIVE");
                const owner = uid === ownerUid;
                const canManage = owner || safeList(room.coHostUids).includes(uid) || safeList(room.moderatorUids).includes(uid);
                const next = {};
                if (action === "request") {
                    if (targetUid !== uid) throw new Error("REQUEST_SELF_ONLY");
                    if (owner || safeList(room.bannedUids).includes(uid) || safeList(room.removedUids).includes(uid) || safeList(room.mutedUids).includes(uid)) throw new Error("REQUEST_NOT_ALLOWED");
                    if (room.seatsLocked === true) throw new Error("SEATS_LOCKED");
                    next.seatRequests = setMembership(room, "seatRequests", uid, true);
                } else if (action === "invite") {
                    if (!owner || targetUid === ownerUid || !["speaker", "cohost", "moderator"].includes(role)) throw new Error("INVITE_NOT_ALLOWED");
                    const approved = safeList(room.approvedSpeakers);
                    if (role !== "moderator" && !approved.includes(targetUid) && approved.length >= (Number(room.seatLayout) || 6) - 1) throw new Error("SEATS_FULL");
                    next.invitedUids = setMembership(room, "invitedUids", targetUid, true);
                    next.removedUids = setMembership(room, "removedUids", targetUid, false);
                    next.bannedUids = setMembership(room, "bannedUids", targetUid, false);
                    if (role !== "moderator") next.approvedSpeakers = setMembership(room, "approvedSpeakers", targetUid, true);
                    if (role === "cohost") next.coHostUids = setMembership(room, "coHostUids", targetUid, true);
                    if (role === "moderator") next.moderatorUids = setMembership(room, "moderatorUids", targetUid, true);
                } else {
                    if (!canManage || !safeList(room.seatRequests).includes(targetUid)) throw new Error("REQUEST_NOT_MANAGEABLE");
                    next.seatRequests = setMembership(room, "seatRequests", targetUid, false);
                    if (action === "accept") {
                        const approved = safeList(room.approvedSpeakers);
                        if (!approved.includes(targetUid) && approved.length >= (Number(room.seatLayout) || 6) - 1) throw new Error("SEATS_FULL");
                        next.approvedSpeakers = setMembership(room, "approvedSpeakers", targetUid, true);
                    }
                }
                next.updatedAt = Date.now();
                transaction.set(ref, next, { merge: true });
                result = { ownerUid, targetUid, action, approvedSpeakers: next.approvedSpeakers || safeList(room.approvedSpeakers), seatRequests: next.seatRequests || safeList(room.seatRequests) };
            });
            return res.json({ success: true, ...result });
        } catch (error) {
            const messages = {
                ROOM_NOT_FOUND: [404, "Audio room not found."],
                ROOM_NOT_ACTIVE: [409, "This audio room is not live."],
                REQUEST_SELF_ONLY: [403, "You can only request your own microphone."],
                REQUEST_NOT_ALLOWED: [403, "You cannot request a microphone seat."],
                SEATS_LOCKED: [409, "The host has locked microphone seats."],
                INVITE_NOT_ALLOWED: [403, "Only the host can invite room members."],
                REQUEST_NOT_MANAGEABLE: [403, "You cannot manage this speaker request."],
                SEATS_FULL: [409, "All microphone seats are occupied."]
            };
            const [status, message] = messages[error.message] || [500, "Speaker action failed."];
            if (status === 500) console.error("Audio room speaker action error:", error.message);
            return sendError(res, status, message);
        }
    });

    app.post("/audio-room/moderation", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { ownerUid, targetUid, action } = req.body || {};
            if (!validUid(ownerUid) || !validUid(targetUid) || !["mute", "unmute", "remove", "ban"].includes(action) || targetUid === ownerUid) return sendError(res, 400, "Invalid moderation request.");
            const uid = req.user.uid;
            const ref = roomRefFor(db, ownerUid);
            const snapshot = await ref.get();
            if (!snapshot.exists) return sendError(res, 404, "Audio room not found.");
            const room = snapshot.data() || {};
            const owner = uid === ownerUid;
            const cohost = safeList(room.coHostUids).includes(uid);
            const moderator = safeList(room.moderatorUids).includes(uid);
            if (!owner && !cohost && !moderator) return sendError(res, 403, "Room moderator access required.");
            if (!owner && safeList(room.coHostUids).includes(targetUid)) return sendError(res, 403, "Only the host can moderate a co-host.");
            if (!owner && safeList(room.moderatorUids).includes(targetUid)) return sendError(res, 403, "Only the host can moderate another moderator.");
            if (action === "ban" && !owner && !cohost) return sendError(res, 403, "Only the host or co-host can ban a user.");
            const changes = { updatedAt: Date.now() };
            if (action === "mute" || action === "unmute") changes.mutedUids = setMembership(room, "mutedUids", targetUid, action === "mute");
            if (["remove", "ban"].includes(action)) {
                changes.approvedSpeakers = setMembership(room, "approvedSpeakers", targetUid, false);
                changes.seatRequests = setMembership(room, "seatRequests", targetUid, false);
                changes.invitedUids = setMembership(room, "invitedUids", targetUid, false);
                changes.removedUids = setMembership(room, "removedUids", targetUid, action === "remove");
                changes.bannedUids = setMembership(room, "bannedUids", targetUid, action === "ban");
            }
            await ref.set(changes, { merge: true });
            if (roomService && ["mute", "unmute", "remove", "ban"].includes(action)) {
                try {
                    if (action === "remove" || action === "ban") {
                        await roomService.removeParticipant(String(room.roomName || `kk_audio_${ownerUid}`), targetUid);
                    } else {
                        const participants = await roomService.listParticipants(String(room.roomName || `kk_audio_${ownerUid}`));
                        const participant = participants.find(item => item.identity === targetUid);
                        const microphone = participant?.tracks?.find(track => track.source === TrackSource.MICROPHONE);
                        if (microphone?.sid) await roomService.mutePublishedTrack(String(room.roomName || `kk_audio_${ownerUid}`), targetUid, microphone.sid, action === "mute");
                    }
                } catch (error) {
                    console.warn("Audio moderation LiveKit action did not reach a connected participant:", error.message);
                }
            }
            return res.json({ success: true, action, targetUid });
        } catch (error) {
            console.error("Audio moderation error:", error.message);
            return sendError(res, 500, "Audio moderation failed.");
        }
    });

    app.post("/audio-room/report", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { ownerUid, targetUid, targetType, reason } = req.body || {};
            if (!validUid(ownerUid) || !validUid(targetUid) || !["room", "user"].includes(targetType) || !["room"].includes(targetType) && targetUid === req.user.uid) return sendError(res, 400, "Invalid report details.");
            const roomSnapshot = await roomRefFor(db, ownerUid).get();
            if (!roomSnapshot.exists) return sendError(res, 404, "Audio room not found.");
            const report = {
                type: targetType === "room" ? "audio_room" : "audio_room_user",
                targetType,
                ownerUid,
                targetUid,
                reporterUid: req.user.uid,
                reason: typeof reason === "string" ? reason.trim().slice(0, 300) : "Reported from audio room",
                status: "open",
                createdAt: Date.now()
            };
            const reportRef = await db.collection("reports").add(report);
            return res.json({ success: true, reportId: reportRef.id });
        } catch (error) {
            console.error("Audio room report error:", error.message);
            return sendError(res, 500, "Could not send report.");
        }
    });

    app.post("/audio-room/close", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const ownerUid = req.body?.ownerUid;
            if (!validUid(ownerUid)) return sendError(res, 400, "Invalid audio room.");
            if (req.user.uid !== ownerUid) return sendError(res, 403, "Only the host can close this audio room.");
            const ref = roomRefFor(db, ownerUid);
            const snapshot = await ref.get();
            if (!snapshot.exists) return sendError(res, 404, "Audio room not found.");
            const endedAt = Date.now();
            await ref.set({ status: "inactive", endedAt, updatedAt: endedAt }, { merge: true });
            if (roomService) {
                try { await roomService.deleteRoom(String(snapshot.get("roomName") || `kk_audio_${ownerUid}`)); }
                catch (error) { console.warn("LiveKit audio room cleanup failed:", error.message); }
            }
            return res.json({ success: true, endedAt });
        } catch (error) {
            console.error("Audio room close error:", error.message);
            return sendError(res, 500, "Could not close audio room.");
        }
    });

    app.post("/live/guest-token", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const sessionId = req.body?.sessionId;
            if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 150) return sendError(res, 400, "Invalid live session.");
            if (!livekitUrl || !livekitApiKey || !livekitApiSecret) return sendError(res, 500, "LiveKit is not configured.");
            const snapshot = await db.collection("live_sessions").doc(sessionId).get();
            if (!snapshot.exists) return sendError(res, 404, "Live session not found.");
            const session = snapshot.data() || {};
            const roomName = String(session.roomName || `live_${sessionId}`);
            const uid = req.user.uid;
            if (session.status !== "live" || roomName !== `live_${sessionId}`) return sendError(res, 409, "This live session is not active.");
            if (safeList(session.removedGuestUids).includes(uid)) return sendError(res, 403, "The host removed you from this live.");
            if (!session.guestInvites || typeof session.guestInvites !== "object" || !session.guestInvites[uid]) return sendError(res, 403, "The host has not invited you to join this live.");
            const inviteCount = Object.keys(session.guestInvites).length;
            if (inviteCount > 3) return sendError(res, 409, "This live has reached its guest limit.");
            const token = new AccessToken(livekitApiKey, livekitApiSecret, { identity: uid, ttl: "6h" });
            token.addGrant({
                roomJoin: true,
                room: roomName,
                canPublish: true,
                canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA],
                canSubscribe: true,
                canPublishData: true
            });
            return res.json({ success: true, token: await token.toJwt(), url: livekitUrl, room: roomName, canPublish: true });
        } catch (error) {
            console.error("Live guest token error:", error.message);
            return sendError(res, 500, "Unable to create live guest token.");
        }
    });

    app.post("/live/report", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const sessionId = req.body?.sessionId;
            const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
            if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 150 || !reason) return sendError(res, 400, "A live session and report reason are required.");
            const snapshot = await db.collection("live_sessions").doc(sessionId).get();
            if (!snapshot.exists) return sendError(res, 404, "Live session not found.");
            const session = snapshot.data() || {};
            const report = await db.collection("reports").add({
                type: "video_live",
                sessionId,
                hostUid: String(session.hostUid || ""),
                reporterUid: req.user.uid,
                reason,
                status: "open",
                createdAt: Date.now()
            });
            return res.json({ success: true, reportId: report.id, message: "Report sent for review." });
        } catch (error) {
            console.error("Live report error:", error.message);
            return sendError(res, 500, "Unable to submit live report.");
        }
    });

    app.post("/live/moderate", authenticateUser, requireFirebase, async (req, res) => {
        try {
            const { sessionId, targetUid, action } = req.body || {};
            if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 150 || !validUid(targetUid) || !["remove", "block"].includes(action)) return sendError(res, 400, "Invalid live moderation request.");
            const ref = db.collection("live_sessions").doc(sessionId);
            const snapshot = await ref.get();
            if (!snapshot.exists) return sendError(res, 404, "Live session not found.");
            const session = snapshot.data() || {};
            if (session.hostUid !== req.user.uid) return sendError(res, 403, "Only the host can moderate this live.");
            if (targetUid === session.hostUid) return sendError(res, 400, "The host cannot be removed from their own live.");
            const invites = session.guestInvites && typeof session.guestInvites === "object" ? { ...session.guestInvites } : {};
            delete invites[targetUid];
            const changes = { guestInvites: invites, updatedAt: Date.now(), removedGuestUids: [...new Set([...safeList(session.removedGuestUids), targetUid])] };
            if (action === "block") changes.blockedUids = [...new Set([...safeList(session.blockedUids), targetUid])];
            await ref.set(changes, { merge: true });
            if (roomService) {
                try { await roomService.removeParticipant(String(session.roomName || `live_${sessionId}`), targetUid); }
                catch (error) { console.warn("Live moderation disconnect did not find a connected participant:", error.message); }
            }
            return res.json({ success: true, action, targetUid });
        } catch (error) {
            console.error("Live moderation error:", error.message);
            return sendError(res, 500, "Live moderation failed.");
        }
    });
}
