
import http from "node:http";
import { URL } from "node:url";
import admin from "firebase-admin";

const PORT = process.env.PORT || 10000;
const API_KEY = process.env.FIREBASE_API_KEY;
const ADMIN_UID = "mbYMqJC4fHUgf1Mf3IhzyEeOa982";

const ALLOWED_COLLECTIONS = new Set([
  "products",
  "product_images",
  "branches",
  "app_settings",
  "contact_settings",
  "videos",
  "honors"
]);

const MAX_BODY_SIZE = 10 * 1024 * 1024;

let db;
let firebaseReady = false;

try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is missing");

  const serviceAccount = JSON.parse(raw);

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }

  db = admin.firestore();
  firebaseReady = true;

  console.log("Firebase Admin initialized");
} catch (error) {
  console.error("Firebase initialization error:", error.message);
}

const loginAttempts = new Map();

function send(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS"
  });

  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;

    req.on("data", chunk => {
      size += chunk.length;

      if (size > MAX_BODY_SIZE) {
        reject(new Error("Request body is too large"));
        req.destroy();
        return;
      }

      body += chunk.toString("utf8");
    });

    req.on("end", () => {
      if (!body) return resolve({});

      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });

    req.on("error", reject);
  });
}

function convertValues(value) {
  if (Array.isArray(value)) {
    return value.map(convertValues);
  }

  if (value && typeof value === "object") {
    if (value.__fidelFieldValue === "serverTimestamp") {
      return admin.firestore.FieldValue.serverTimestamp();
    }

    if (value.__fidelFieldValue === "delete") {
      return admin.firestore.FieldValue.delete();
    }

    const result = {};

    for (const [key, item] of Object.entries(value)) {
      result[key] = convertValues(item);
    }

    return result;
  }

  return value;
}

function cleanDocument(doc) {
  return {
    id: doc.id,
    ...doc.data()
  };
}

function validCollection(name) {
  return ALLOWED_COLLECTIONS.has(name);
}

async function verifyAdmin(req) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    throw new Error("UNAUTHORIZED");
  }

  const token = header.substring(7);
  const decoded = await admin.auth().verifyIdToken(token);

  if (decoded.uid !== ADMIN_UID) {
    throw new Error("FORBIDDEN");
  }

  return decoded;
}

async function handle(req, res) {
  if (req.method === "OPTIONS") {
    return send(res, 204, {});
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  const method = req.method;

  if (path === "/health" && method === "GET") {
    return send(res, 200, {
      service: "Fidel API",
      firebaseAdminReady: firebaseReady
    });
  }

  if (!firebaseReady) {
    return send(res, 503, { error: "Firebase is not ready" });
  }

  // PUBLIC READ-ONLY ROUTES FOR CUSTOMER APP
  // Only GET is allowed. No public write access.

  if (path.startsWith("/public/data/")) {
    if (method !== "GET") {
      return send(res, 405, { error: "Method not allowed" });
    }

    const publicParts = path.split("/").filter(Boolean);
    const collection = publicParts[2];
    const docId = publicParts[3];
    const subcollection = publicParts[4];

    if (!validCollection(collection)) {
      return send(res, 403, { error: "Collection not allowed" });
    }

    try {
      // GET /public/data/product_images/{productId}/images

      if (publicParts.length === 5) {
        if (
          collection !== "product_images" ||
          subcollection !== "images" ||
          !docId
        ) {
          return send(res, 403, {
            error: "Subcollection not allowed"
          });
        }

        const snapshot = await db
          .collection("product_images")
          .doc(docId)
          .collection("images")
          .orderBy("sortOrder")
          .get();

        return send(res, 200, {
          documents: snapshot.docs.map(cleanDocument)
        });
      }

      // GET /public/data/{collection}

      if (publicParts.length === 3) {
        let query = db.collection(collection);

        if (
          collection === "branches" &&
          url.searchParams.get("active") === "true"
        ) {
          query = query.where("active", "==", true);
        }

        const snapshot = await query.get();

        const documents = snapshot.docs.map(doc => {
          const item = cleanDocument(doc);

          // Do not expose product inventory to customers.
          if (collection === "products") {
            delete item.stock;
          }

          return item;
        });

        return send(res, 200, { documents });
      }

      // GET /public/data/{collection}/{docId}

      if (publicParts.length === 4 && docId) {
        const snapshot = await db
          .collection(collection)
          .doc(docId)
          .get();

        if (!snapshot.exists) {
          return send(res, 404, {
            error: "Document not found"
          });
        }

        const item = cleanDocument(snapshot);

        if (collection === "products") {
          delete item.stock;
        }

        return send(res, 200, item);
      }

      return send(res, 404, {
        error: "Route not found"
      });

    } catch (error) {
      console.error("Public API error:", error);

      return send(res, 500, {
        error: error.message || "Internal server error"
      });
    }
  }

  // LOGIN

  if (path === "/admin/login" && method === "POST") {
    const ip =
      req.headers["x-forwarded-for"] ||
      req.socket.remoteAddress ||
      "unknown";

    const now = Date.now();
    const previous = loginAttempts.get(ip);

    if (
      previous &&
      previous.count >= 10 &&
      now - previous.time < 10 * 60 * 1000
    ) {
      return send(res, 429, {
        error: "تعداد تلاش‌ها زیاد است. کمی بعد دوباره تلاش کنید."
      });
    }

    try {
      const body = await readBody(req);

      if (!API_KEY) {
        return send(res, 500, {
          error: "FIREBASE_API_KEY is missing"
        });
      }

      const response = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            email: body.email,
            password: body.password,
            returnSecureToken: true
          })
        }
      );

      const result = await response.json();

      if (!response.ok) {
        loginAttempts.set(ip, {
          count: (previous?.count || 0) + 1,
          time: previous?.time || now
        });

        return send(res, 401, {
          error: result.error?.message || "ورود ناموفق بود"
        });
      }

      if (result.localId !== ADMIN_UID) {
        return send(res, 403, {
          error: "این حساب اجازه ورود به پنل مدیریت را ندارد."
        });
      }

      loginAttempts.delete(ip);

      return send(res, 200, {
        idToken: result.idToken,
        refreshToken: result.refreshToken,
        expiresIn: result.expiresIn,
        localId: result.localId
      });

    } catch (error) {
      return send(res, 400, {
        error: error.message
      });
    }
  }

  // REFRESH TOKEN

  if (path === "/admin/refresh" && method === "POST") {
    try {
      const body = await readBody(req);

      if (!API_KEY || !body.refreshToken) {
        return send(res, 400, {
          error: "Refresh token is required"
        });
      }

      const response = await fetch(
        `https://securetoken.googleapis.com/v1/token?key=${API_KEY}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: body.refreshToken
          })
        }
      );

      const result = await response.json();

      if (!response.ok) {
        return send(res, 401, {
          error: result.error?.message || "Refresh failed"
        });
      }

      const decoded = await admin.auth().verifyIdToken(result.id_token);

      if (decoded.uid !== ADMIN_UID) {
        return send(res, 403, {
          error: "Forbidden"
        });
      }

      return send(res, 200, {
        idToken: result.id_token,
        refreshToken: result.refresh_token,
        expiresIn: result.expires_in,
        localId: result.user_id
      });

    } catch (error) {
      return send(res, 401, {
        error: error.message
      });
    }
  }

  // PASSWORD RESET

  if (path === "/admin/password-reset" && method === "POST") {
    try {
      const body = await readBody(req);

      const response = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${API_KEY}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            requestType: "PASSWORD_RESET",
            email: body.email
          })
        }
      );

      const result = await response.json();

      if (!response.ok) {
        return send(res, 400, {
          error: result.error?.message || "Password reset failed"
        });
      }

      return send(res, 200, {
        success: true
      });

    } catch (error) {
      return send(res, 400, {
        error: error.message
      });
    }
  }

  // ALL OTHER ADMIN ROUTES REQUIRE AUTHENTICATION

  try {
    await verifyAdmin(req);
  } catch (error) {
    const status = error.message === "FORBIDDEN" ? 403 : 401;

    return send(res, status, {
      error: error.message
    });
  }

  if (path === "/admin/me" && method === "GET") {
    return send(res, 200, {
      uid: ADMIN_UID,
      authorized: true
    });
  }

  // BATCH OPERATIONS

  if (path === "/batch" && method === "POST") {
    try {
      const body = await readBody(req);
      const operations = body.operations;

      if (
        !Array.isArray(operations) ||
        operations.length === 0 ||
        operations.length > 450
      ) {
        return send(res, 400, {
          error: "Invalid batch operations"
        });
      }

      const batch = db.batch();

      for (const operation of operations) {
        const { type, collection, id, data, merge } = operation;

        if (
          !validCollection(collection) ||
          !id ||
          typeof id !== "string"
        ) {
          return send(res, 400, {
            error: "Invalid batch path"
          });
        }

        const ref = db.collection(collection).doc(id);

        if (type === "set") {
          batch.set(
            ref,
            convertValues(data || {}),
            { merge: merge !== false }
          );
        } else if (type === "delete") {
          batch.delete(ref);
        } else {
          return send(res, 400, {
            error: "Unsupported batch operation"
          });
        }
      }

      await batch.commit();

      return send(res, 200, {
        success: true
      });

    } catch (error) {
      return send(res, 400, {
        error: error.message
      });
    }
  }

  // DATA ROUTES

  if (!path.startsWith("/data/")) {
    return send(res, 404, {
      error: "Route not found"
    });
  }

  const parts = path.split("/").filter(Boolean);
  const collection = parts[1];
  const docId = parts[2];
  const subcollection = parts[3];
  const subDocId = parts[4];

  if (!validCollection(collection)) {
    return send(res, 403, {
      error: "Collection not allowed"
    });
  }

  try {
    // GET COLLECTION

    if (parts.length === 2 && method === "GET") {
      const snapshot = await db.collection(collection).get();

      return send(res, 200, {
        documents: snapshot.docs.map(cleanDocument)
      });
    }

    // CREATE DOCUMENT WITH AUTO ID

    if (parts.length === 2 && method === "POST") {
      const body = await readBody(req);

      const ref = await db
        .collection(collection)
        .add(convertValues(body));

      return send(res, 201, {
        id: ref.id
      });
    }

    if (!docId) {
      return send(res, 400, {
        error: "Document ID required"
      });
    }

    const docRef = db.collection(collection).doc(docId);

    // GET SUBCOLLECTION

    if (parts.length === 4 && method === "GET") {
      if (
        collection !== "product_images" ||
        subcollection !== "images"
      ) {
        return send(res, 403, {
          error: "Subcollection not allowed"
        });
      }

      const snapshot = await docRef
        .collection("images")
        .orderBy("sortOrder")
        .get();

      return send(res, 200, {
        documents: snapshot.docs.map(cleanDocument)
      });
    }

    // GET / SET / DELETE SUBCOLLECTION DOCUMENT

    if (parts.length === 5) {
      if (
        collection !== "product_images" ||
        subcollection !== "images" ||
        !subDocId
      ) {
        return send(res, 403, {
          error: "Subcollection not allowed"
        });
      }

      const imageRef = docRef
        .collection("images")
        .doc(subDocId);

      if (method === "GET") {
        const snap = await imageRef.get();

        if (!snap.exists) {
          return send(res, 404, {
            error: "Not found"
          });
        }

        return send(res, 200, cleanDocument(snap));
      }

      if (method === "PUT" || method === "PATCH") {
        const body = await readBody(req);

        await imageRef.set(
          convertValues(body),
          { merge: method === "PATCH" }
        );

        return send(res, 200, {
          success: true
        });
      }

      if (method === "DELETE") {
        await imageRef.delete();

        return send(res, 200, {
          success: true
        });
      }
    }

    // GET DOCUMENT

    if (parts.length === 3 && method === "GET") {
      const snap = await docRef.get();

      if (!snap.exists) {
        return send(res, 404, {
          error: "Document not found"
        });
      }

      return send(res, 200, cleanDocument(snap));
    }

    // CREATE OR UPDATE DOCUMENT

    if (
      parts.length === 3 &&
      (method === "PUT" || method === "PATCH")
    ) {
      const body = await readBody(req);

      await docRef.set(
        convertValues(body),
        { merge: method === "PATCH" }
      );

      return send(res, 200, {
        success: true
      });
    }

    // DELETE DOCUMENT

    if (parts.length === 3 && method === "DELETE") {
      await docRef.delete();

      return send(res, 200, {
        success: true
      });
    }

    return send(res, 404, {
      error: "Route not found"
    });

  } catch (error) {
    console.error("API error:", error);

    return send(res, 500, {
      error: error.message || "Internal server error"
    });
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error("Request error:", error);

    send(res, 500, {
      error: "Internal server error"
    });
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Fidel API running on port ${PORT}`);
});
