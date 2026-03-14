/**
 * FieldOps v2 - Cloudflare Worker
 * Bindings: DB (D1), ASSETS (static)
 * No R2 - photos and voice notes stored as base64 BLOBs in D1
 */

const MAX_PHOTO_BYTES = 800 * 1024;   // 0.8 MB
const MAX_VOICE_BYTES = 1024 * 1024;  // 1 MB

// ── Helpers ───────────────────────────────────────────────────────────────────
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });

const err = (msg, status = 400) => json({ error: msg }, status);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
};

function stripDataURI(str) {
  const m = str.match(/^data:[^;]+;base64,(.+)$/s);
  return m ? m[1] : str;
}

async function nextRef(db) {
  const row = await db
    .prepare("UPDATE wo_counter SET counter = counter + 1 WHERE id = 1 RETURNING counter")
    .first();
  return `WO-${row.counter}`;
}

// ── PIN auth check ────────────────────────────────────────────────────────────
async function checkPin(db, role, pin) {
  const row = await db
    .prepare("SELECT value_en FROM settings WHERE key = ?")
    .bind(`pin.${role}`)
    .first();
  return row && row.value_en === String(pin);
}

// ── Main handler ──────────────────────────────────────────────────────────────
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS")
      return new Response(null, { headers: corsHeaders });

    if (url.pathname.startsWith("/api/")) {
      try { return await router(request, env, url); }
      catch (e) { console.error(e); return err("Server error", 500); }
    }

    // Serve SPA
    const res = await env.ASSETS.fetch(request);
    if (res.status === 404)
      return env.ASSETS.fetch(new Request(`${url.origin}/index.html`, request));
    return res;
  },
};

// ── Router ────────────────────────────────────────────────────────────────────
async function router(request, env, url) {
  const { DB } = env;
  const method = request.method;
  const parts  = url.pathname.replace(/^\/api\//, "").split("/");
  const res0   = parts[0];  // resource
  const id     = parts[1];  // :id
  const sub    = parts[2];  // sub-resource

  // ── POST /api/auth ────────────────────────────────────────────────────────
  if (res0 === "auth" && method === "POST") {
    const { role, pin } = await request.json();
    if (!["admin", "technician"].includes(role)) return err("Invalid role");
    const ok = await checkPin(DB, role, pin);
    if (!ok) return err("Wrong PIN", 401);
    return json({ ok: true, role });
  }

  // ── GET /api/settings?lang= ─────────────────────────────────────────────────
  if (res0 === "settings" && !id && method === "GET") {
    const lang = url.searchParams.get("lang") === "ar" ? "ar" : "en";
    const col  = lang === "ar" ? "value_ar" : "value_en";
    const rows = await DB.prepare(`SELECT key, ${col} AS v FROM settings`).all();
    const map  = {};
    for (const r of rows.results) {
      if (!r.key.startsWith("pin.")) map[r.key] = r.v;
    }
    return json(map);
  }

  // ── GET /api/settings/all  (admin: all rows with both languages + PINs) ────
  if (res0 === "settings" && id === "all" && method === "GET") {
    const rows = await DB.prepare(
      "SELECT key, value_en, value_ar FROM settings ORDER BY key"
    ).all();
    return json(rows.results);
  }

  // ── PUT /api/settings/:key  (admin: update a single setting) ────────────────
  if (res0 === "settings" && id && id !== "all" && method === "PUT") {
    const b = await request.json();
    // Validate PIN fields are not empty
    if (id.startsWith("pin.") && (!b.value_en || b.value_en.trim().length < 4))
      return err("PIN must be at least 4 characters");
    const result = await DB.prepare(
      "UPDATE settings SET value_en = ?, value_ar = ? WHERE key = ?"
    ).bind(
      String(b.value_en ?? "").trim(),
      String(b.value_ar ?? "").trim(),
      id
    ).run();
    if (result.meta.changes === 0) return err("Setting not found", 404);
    return json({ ok: true });
  }

  // ── WORK ORDERS ───────────────────────────────────────────────────────────

  if (res0 === "work-orders") {

    // GET /api/work-orders
    if (!id && method === "GET") {
      const status   = url.searchParams.get("status") || null;
      const techId   = url.searchParams.get("tech")   || null;
      const page     = Math.max(1, parseInt(url.searchParams.get("page")  ?? "1"));
      const limit    = Math.min(50,  parseInt(url.searchParams.get("limit") ?? "20"));
      const offset   = (page - 1) * limit;

      const where = ["1=1"], p = [];
      if (status) { where.push("wo.status = ?");        p.push(status); }
      if (techId) { where.push("wo.technician_id = ?"); p.push(techId); }

      const rows = await DB.prepare(`
        SELECT wo.id, wo.ref, wo.client_name, wo.client_phone,
               wo.type_en, wo.type_ar, wo.site_address,
               wo.site_lat, wo.site_lng,
               wo.status, wo.priority,
               wo.photo_count, wo.voice_count,
               wo.created_at, wo.updated_at,
               t.name_en AS tech_name_en,
               t.name_ar AS tech_name_ar,
               t.phone   AS tech_phone,
               wo.technician_id
        FROM   work_orders wo
        LEFT JOIN technicians t ON t.id = wo.technician_id
        WHERE  ${where.join(" AND ")}
        ORDER BY
          CASE wo.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2
                           WHEN 'medium' THEN 3 ELSE 4 END,
          wo.created_at DESC
        LIMIT ? OFFSET ?
      `).bind(...p, limit, offset).all();

      const total = await DB.prepare(
        `SELECT COUNT(*) AS n FROM work_orders wo WHERE ${where.join(" AND ")}`
      ).bind(...p).first();

      return json({ data: rows.results, total: total.n, page, limit });
    }

    // GET /api/work-orders/:id
    if (id && !sub && method === "GET") {
      const wo = await DB.prepare(`
        SELECT wo.*,
               t.name_en AS tech_name_en, t.name_ar AS tech_name_ar,
               t.phone AS tech_phone, t.speciality AS tech_speciality
        FROM   work_orders wo
        LEFT JOIN technicians t ON t.id = wo.technician_id
        WHERE  wo.id = ?
      `).bind(id).first();
      if (!wo) return err("Not found", 404);

      // Photo metadata (no blob)
      const photos = await DB.prepare(
        "SELECT id, caption, tag, size_bytes, width, height, lat, lng, created_at FROM photos WHERE work_order_id = ? ORDER BY created_at"
      ).bind(id).all();

      // Voice metadata (no blob)
      const voices = await DB.prepare(
        "SELECT id, duration_sec, size_bytes, created_at FROM voice_notes WHERE work_order_id = ? ORDER BY created_at"
      ).bind(id).all();

      return json({ ...wo, photos: photos.results, voices: voices.results });
    }

    // POST /api/work-orders
    if (!id && method === "POST") {
      const b     = await request.json();
      if (!b.client_name) return err("client_name required");
      if (!b.type_en)     return err("type_en required");
      const ref   = await nextRef(DB);
      const newId = crypto.randomUUID();
      await DB.prepare(`
        INSERT INTO work_orders
          (id, ref, client_name, client_phone, type_en, type_ar,
           site_address, site_lat, site_lng, notes,
           status, priority, technician_id, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).bind(
        newId, ref,
        b.client_name, b.client_phone ?? null,
        b.type_en, b.type_ar ?? null,
        b.site_address ?? null, b.site_lat ?? null, b.site_lng ?? null,
        b.notes ?? null,
        b.status   ?? "pending",
        b.priority ?? "medium",
        b.technician_id ?? null,
        b.created_by    ?? null
      ).run();
      return json({ id: newId, ref }, 201);
    }

    // PATCH /api/work-orders/:id
    if (id && !sub && method === "PATCH") {
      const b = await request.json();
      const allowed = [
        "client_name","client_phone","type_en","type_ar",
        "site_address","site_lat","site_lng","notes",
        "status","priority","technician_id",
      ];
      const fields = ["updated_at = datetime('now')"], vals = [];
      for (const k of allowed) {
        if (k in b) { fields.push(`${k} = ?`); vals.push(b[k]); }
      }
      await DB.prepare(
        `UPDATE work_orders SET ${fields.join(", ")} WHERE id = ?`
      ).bind(...vals, id).run();
      return json({ ok: true });
    }

    // DELETE /api/work-orders/:id
    if (id && !sub && method === "DELETE") {
      await DB.prepare("DELETE FROM work_orders WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  // ── PHOTOS ────────────────────────────────────────────────────────────────

  if (res0 === "photos") {

    // POST /api/photos
    if (!id && method === "POST") {
      const b = await request.json();
      if (!b.work_order_id) return err("work_order_id required");
      if (!b.data)          return err("data required");

      const base64 = stripDataURI(b.data);
      const size   = Math.ceil(base64.length * 3 / 4);
      if (size > MAX_PHOTO_BYTES)
        return err(`Photo too large: ${(size/1024).toFixed(0)} KB. Max ${MAX_PHOTO_BYTES/1024} KB`, 413);

      const newId = crypto.randomUUID();
      await DB.prepare(`
        INSERT INTO photos (id, work_order_id, data, caption, size_bytes, width, height, lat, lng, tag)
        VALUES (?,?,?,?,?,?,?,?,?,?)
      `).bind(newId, b.work_order_id, base64, b.caption ?? null,
               size, b.width ?? null, b.height ?? null,
               b.lat ?? null, b.lng ?? null, b.tag ?? "general").run();
      return json({ id: newId, url: `/api/photos/${newId}`, size_bytes: size }, 201);
    }

    // GET /api/photos/:id/data  → return base64 as JSON data URI (used by frontend)
    if (id && sub === "data" && method === "GET") {
      const row = await DB.prepare("SELECT data FROM photos WHERE id = ?").bind(id).first();
      if (!row) return err("Not found", 404);
      const clean = row.data.replace(/\s/g, "");
      return json({ data: `data:image/jpeg;base64,${clean}` });
    }

    // GET /api/photos/:id  → stream binary image
    if (id && !sub && method === "GET") {
      const row = await DB.prepare("SELECT data FROM photos WHERE id = ?").bind(id).first();
      if (!row) return err("Not found", 404);
      try {
        const clean  = row.data.replace(/\s/g, "");
        const bStr   = atob(clean);
        const bytes  = Uint8Array.from(bStr, c => c.charCodeAt(0));
        return new Response(bytes, {
          headers: {
            "Content-Type":  "image/jpeg",
            "Cache-Control": "private, max-age=86400",
            "Access-Control-Allow-Origin": "*",
          },
        });
      } catch(e) {
        // Fallback: send as data URI in an HTML page (never fails)
        const clean = row.data.replace(/\s/g, "");
        return new Response(
          `<img src="data:image/jpeg;base64,${clean}" style="max-width:100%">`,
          { headers: { "Content-Type": "text/html", "Access-Control-Allow-Origin": "*" } }
        );
      }
    }

    // DELETE /api/photos/:id
    if (id && method === "DELETE") {
      await DB.prepare("DELETE FROM photos WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  // ── VOICE NOTES ───────────────────────────────────────────────────────────

  if (res0 === "voice-notes") {

    // POST /api/voice-notes
    if (!id && method === "POST") {
      const b = await request.json();
      if (!b.work_order_id) return err("work_order_id required");
      if (!b.data)          return err("data required");

      const base64 = stripDataURI(b.data);
      const size   = Math.ceil(base64.length * 3 / 4);
      if (size > MAX_VOICE_BYTES)
        return err(`Voice note too large: ${(size/1024).toFixed(0)} KB. Max 1 MB`, 413);

      const newId = crypto.randomUUID();
      await DB.prepare(`
        INSERT INTO voice_notes (id, work_order_id, data, duration_sec, size_bytes)
        VALUES (?,?,?,?,?)
      `).bind(newId, b.work_order_id, base64, b.duration_sec ?? null, size).run();
      return json({ id: newId, size_bytes: size }, 201);
    }

    // GET /api/voice-notes/:id → stream audio
    if (id && method === "GET") {
      const row = await DB.prepare("SELECT data FROM voice_notes WHERE id = ?").bind(id).first();
      if (!row) return err("Not found", 404);
      const binary = atob(row.data);
      const bytes  = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Response(bytes.buffer, {
        headers: {
          "Content-Type": "audio/webm",
          "Cache-Control": "private, max-age=86400",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // DELETE /api/voice-notes/:id
    if (id && method === "DELETE") {
      await DB.prepare("DELETE FROM voice_notes WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  // ── TECHNICIANS ───────────────────────────────────────────────────────────

  if (res0 === "technicians") {

    if (!id && method === "GET") {
      const rows = await DB.prepare(
        "SELECT * FROM technicians WHERE is_active = 1 ORDER BY name_en"
      ).all();
      return json(rows.results);
    }

    if (!id && method === "POST") {
      const b     = await request.json();
      if (!b.name_en) return err("name_en required");
      const newId = crypto.randomUUID();
      await DB.prepare(
        "INSERT INTO technicians (id, name_en, name_ar, phone, speciality) VALUES (?,?,?,?,?)"
      ).bind(newId, b.name_en, b.name_ar ?? null, b.phone ?? null, b.speciality ?? null).run();
      return json({ id: newId }, 201);
    }

    if (id && method === "DELETE") {
      await DB.prepare("UPDATE technicians SET is_active = 0 WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  return err("Not found", 404);
}
