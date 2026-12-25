import {
  verifyIdTokenSimple,
  getGoogleAccessToken,
  getFirestoreDocREST,
} from "./adminUtils.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";

let cachedAccessToken: string | null = null;
let cachedTokenExpiry = 0;
let cachedProjectId: string | null = null;

async function getCachedAccessToken(serviceAccount: any, scopes: string[]) {
  const now = Date.now();
  if (
    cachedAccessToken &&
    cachedProjectId === serviceAccount.project_id &&
    cachedTokenExpiry > now + 60_000
  ) {
    return cachedAccessToken;
  }
  cachedAccessToken = await getGoogleAccessToken(serviceAccount, scopes);
  cachedProjectId = serviceAccount.project_id;
  cachedTokenExpiry = now + 3500_000;
  return cachedAccessToken;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
) {
  if (req.method === "GET") {
    return res.status(200).json({ status: "alive" });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST" });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const idToken = authHeader.replace("Bearer ", "");

  try {
    let saRaw = process.env.FIREBASE_SERVICE_ACCOUNT || "";
    if (!saRaw) {
      return res.status(503).json({ error: "Admin credentials not configured" });
    }
    if (saRaw.startsWith("'") && saRaw.endsWith("'")) {
      saRaw = saRaw.slice(1, -1);
    }

    let serviceAccount: any;
    try {
      serviceAccount = JSON.parse(saRaw);
    } catch {
      serviceAccount = JSON.parse(saRaw.replace(/\r?\n/g, "\\n"));
    }

    if (serviceAccount.private_key) {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    }

    const projectId = serviceAccount.project_id;
    const scopes = [
      "https://www.googleapis.com/auth/identitytoolkit",
      "https://www.googleapis.com/auth/datastore",
    ];

    const [decoded, accessToken] = await Promise.all([
      verifyIdTokenSimple(idToken, projectId),
      getCachedAccessToken(serviceAccount, scopes),
    ]);

    const caller = await getFirestoreDocREST(
      projectId,
      accessToken,
      "users",
      decoded.user_id
    );

    if (!caller || caller.status !== "active" || caller.isDeleted === true) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { uid, memberId, name } = req.body as {
      uid?: string;
      memberId?: string;
      name?: string;
    };

    if (!uid || typeof uid !== "string") {
      return res.status(400).json({ error: "Missing uid" });
    }

    const member = await getFirestoreDocREST(
      projectId,
      accessToken,
      "users",
      uid
    );

    if (!member || member.status !== "active" || member.isDeleted === true) {
      return res.status(404).json({ error: "Member not found or inactive" });
    }

    const cardName = `${member.name || ""} ${member.surname || ""}`.trim();
    if (
      (memberId && member.memberId && String(memberId) !== String(member.memberId)) ||
      (name && cardName && String(name).trim().toLowerCase() !== cardName.toLowerCase())
    ) {
      return res.status(400).json({ error: "Card details do not match" });
    }

    return res.status(200).json({
      uid: member.uid,
      memberId: member.memberId || "",
      name: member.name || "",
      surname: member.surname || "",
      status: member.status,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[verify-card] Failed:", message);
    return res.status(500).json({ error: message });
  }
}
