// Günlük Hediye Kutusu.
// Öğrenci o günün tüm görevlerini tamamlayınca (veli "Bugün" ekranında son görevi tamamladığında)
// ekranda bir hediye kutusu çıkar. Kutu açılınca velinin önceden tanımladığı hediye gösterilir.
//
//  - Hediye havuzu (dbo.StudentGifts) yalnızca veli tarafından yönetilir; öğrenci listeyi göremez
//    (sürpriz bozulmasın).
//  - Gün başına tek hediye (dbo.StudentDailyGiftClaims, UQ student_id+claim_date). Hak kazanma
//    sunucuda doğrulanır: o günün tamamlanabilir görevlerinin hepsi 'tamamlandi' olmalı.
//  - Seçim önceliği: o güne tarihli hediye → havuzdan rastgele → varsayılan sanal rozet.
const { sql, withRequest } = require('./db')
const { isConfigError } = require('./config')
const { json } = require('./http')
const { isSessionError } = require('./security')
const { requireStudentContext } = require('./studentScope')

// Frontend'deki src/utils/dailyGiftEligibility.js ile aynı küme: mola/yemek ve serbest zaman/spor
// gibi aktiviteler ile özel dersler "tamamlanması gereken görev" sayılmaz.
const NON_COUNTED_TASK_TYPES = [
  'mola', 'dinlenme', 'yemek', 'yemek-dinlenme',
  'serbest-zaman', 'sosyal-aktivite', 'spor', 'sanat-hobi', 'uyku-hazirligi', 'gunluk-rutin',
  'ozel-ders',
]

// Veli henüz hediye tanımlamadıysa verilen sanal ödüller.
const DEFAULT_GIFTS = [
  { emoji: '🏆', title: 'Günün Şampiyonu Rozeti', description: 'Bugün tüm görevlerini bitirdin. Bu kupa tamamen senin!' },
  { emoji: '⭐', title: 'Süper Yıldız Rozeti', description: 'Disiplinin ve emeğinle bugünün yıldızı oldun.' },
  { emoji: '🚀', title: 'Roket Hızı Rozeti', description: 'Hedeflerine roket hızıyla ilerliyorsun. Böyle devam!' },
  { emoji: '🦸', title: 'Süper Kahraman Rozeti', description: 'Görevlerini tek tek yendin. Bugünün kahramanı sensin!' },
]

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function istanbulTodayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date())
}

function toISODate(value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function cleanText(value, maxLength) {
  if (value == null) return null
  const text = String(value).trim()
  return text ? text.slice(0, maxLength) : null
}

function cleanImageUrl(value) {
  const url = cleanText(value, 1000)
  if (!url) return null
  return /^https:\/\//i.test(url) ? url : undefined
}

function sanitizeGift(record) {
  return {
    id: record.id,
    studentId: record.student_id,
    title: record.title,
    description: record.description || '',
    emoji: record.emoji || '🎁',
    imageUrl: record.image_url || '',
    giftDate: toISODate(record.gift_date),
    isRepeatable: Boolean(record.is_repeatable),
    isActive: Boolean(record.is_active),
    createdAt: record.created_at,
  }
}

function sanitizeClaim(record) {
  if (!record) return null
  return {
    id: record.id,
    date: toISODate(record.claim_date),
    source: record.source,
    title: record.title,
    description: record.description || '',
    emoji: record.emoji || '🎁',
    imageUrl: record.image_url || '',
    openedAt: record.opened_at,
    deliveredAt: record.delivered_at || null,
    createdAt: record.created_at,
  }
}

function handleError(error, label, fallbackMessage) {
  if (isConfigError(error)) return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
  if (isSessionError(error)) return json(401, { error: 'Oturum geçersiz.' })
  console.error(`${label} failed`, error)
  return json(500, { error: fallbackMessage })
}

// Hediye havuzunu yalnızca veli (veya veli adına öğrenci paneline geçmiş oturum) yönetir.
async function requireParentGiftContext(request, studentIdOverride) {
  const context = await requireStudentContext(request, { studentId: studentIdOverride })
  if (context.error) return context
  if (context.actorRole !== 'ebeveyn') {
    return { error: json(403, { error: 'Hediyeleri yalnızca veli yönetebilir.' }) }
  }
  return context
}

function readGiftPayload(payload, { partial = false } = {}) {
  const fields = {}
  if (!partial || payload.title !== undefined) {
    const title = cleanText(payload.title, 120)
    if (!title) return { error: 'Hediye adı boş olamaz.' }
    fields.title = title
  }
  if (payload.description !== undefined) fields.description = cleanText(payload.description, 500)
  if (payload.emoji !== undefined) fields.emoji = cleanText(payload.emoji, 16)
  if (payload.imageUrl !== undefined) {
    const imageUrl = cleanImageUrl(payload.imageUrl)
    if (imageUrl === undefined) return { error: 'Görsel adresi https:// ile başlamalı.' }
    fields.imageUrl = imageUrl
  }
  if (payload.giftDate !== undefined) {
    if (payload.giftDate && !DATE_RE.test(payload.giftDate)) return { error: 'Geçersiz tarih.' }
    fields.giftDate = payload.giftDate || null
  }
  if (payload.isRepeatable !== undefined) fields.isRepeatable = Boolean(payload.isRepeatable)
  if (payload.isActive !== undefined) fields.isActive = Boolean(payload.isActive)
  return { fields }
}

const GIFT_COLUMNS = {
  title: { column: 'title', type: () => sql.NVarChar(120) },
  description: { column: 'description', type: () => sql.NVarChar(500) },
  emoji: { column: 'emoji', type: () => sql.NVarChar(16) },
  imageUrl: { column: 'image_url', type: () => sql.NVarChar(1000) },
  giftDate: { column: 'gift_date', type: () => sql.Date },
  isRepeatable: { column: 'is_repeatable', type: () => sql.Bit },
  isActive: { column: 'is_active', type: () => sql.Bit },
}

const SELECT_GIFT_COLUMNS =
  'id, student_id, title, description, emoji, image_url, gift_date, is_repeatable, is_active, created_at'

async function listGiftsHandler(request) {
  try {
    const { error, studentId } = await requireParentGiftContext(request)
    if (error) return error

    const requestDb = await withRequest({ studentId: { type: sql.UniqueIdentifier, value: studentId } })
    const result = await requestDb.query(`
      SELECT ${SELECT_GIFT_COLUMNS}
      FROM dbo.StudentGifts
      WHERE student_id = @studentId
      ORDER BY is_active DESC, CASE WHEN gift_date IS NULL THEN 1 ELSE 0 END, gift_date, created_at DESC;
    `)
    const claimsDb = await withRequest({ studentId: { type: sql.UniqueIdentifier, value: studentId } })
    const claims = await claimsDb.query(`
      SELECT TOP 30 id, claim_date, source, title, description, emoji, image_url, opened_at, delivered_at, created_at
      FROM dbo.StudentDailyGiftClaims
      WHERE student_id = @studentId
      ORDER BY claim_date DESC;
    `)
    return json(200, {
      gifts: result.recordset.map(sanitizeGift),
      claims: claims.recordset.map(sanitizeClaim),
    })
  } catch (error) {
    return handleError(error, 'listGiftsHandler', 'Hediyeler yüklenemedi.')
  }
}

async function createGiftHandler(request) {
  try {
    const payload = (await request.json().catch(() => null)) || {}
    const { error, studentId, actorId } = await requireParentGiftContext(request, payload.studentId)
    if (error) return error

    const { error: validationError, fields } = readGiftPayload(payload)
    if (validationError) return json(400, { error: validationError })

    const requestDb = await withRequest({
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      createdBy: { type: sql.UniqueIdentifier, value: actorId || null },
      title: { type: sql.NVarChar(120), value: fields.title },
      description: { type: sql.NVarChar(500), value: fields.description ?? null },
      emoji: { type: sql.NVarChar(16), value: fields.emoji ?? null },
      imageUrl: { type: sql.NVarChar(1000), value: fields.imageUrl ?? null },
      giftDate: { type: sql.Date, value: fields.giftDate ?? null },
      isRepeatable: { type: sql.Bit, value: fields.isRepeatable ?? true },
    })
    const result = await requestDb.query(`
      INSERT INTO dbo.StudentGifts (student_id, title, description, emoji, image_url, gift_date, is_repeatable, created_by_user_id)
      OUTPUT inserted.id, inserted.student_id, inserted.title, inserted.description, inserted.emoji, inserted.image_url,
             inserted.gift_date, inserted.is_repeatable, inserted.is_active, inserted.created_at
      VALUES (@studentId, @title, @description, @emoji, @imageUrl, @giftDate, @isRepeatable, @createdBy);
    `)
    return json(201, { gift: sanitizeGift(result.recordset[0]) })
  } catch (error) {
    return handleError(error, 'createGiftHandler', 'Hediye eklenemedi.')
  }
}

async function updateGiftHandler(request) {
  try {
    const payload = (await request.json().catch(() => null)) || {}
    const { error, studentId } = await requireParentGiftContext(request, payload.studentId)
    if (error) return error

    const { error: validationError, fields } = readGiftPayload(payload, { partial: true })
    if (validationError) return json(400, { error: validationError })

    const bindings = {
      id: { type: sql.UniqueIdentifier, value: request.params.giftId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    }
    const setClauses = []
    for (const [key, value] of Object.entries(fields)) {
      const meta = GIFT_COLUMNS[key]
      setClauses.push(`${meta.column} = @${key}`)
      bindings[key] = { type: meta.type(), value }
    }
    if (setClauses.length === 0) return json(400, { error: 'Güncellenecek alan bulunamadı.' })

    const requestDb = await withRequest(bindings)
    const result = await requestDb.query(`
      UPDATE dbo.StudentGifts
      SET ${setClauses.join(', ')}, updated_at = SYSUTCDATETIME()
      OUTPUT inserted.id, inserted.student_id, inserted.title, inserted.description, inserted.emoji, inserted.image_url,
             inserted.gift_date, inserted.is_repeatable, inserted.is_active, inserted.created_at
      WHERE id = @id AND student_id = @studentId;
    `)
    if (!result.recordset[0]) return json(404, { error: 'Hediye bulunamadı.' })
    return json(200, { gift: sanitizeGift(result.recordset[0]) })
  } catch (error) {
    return handleError(error, 'updateGiftHandler', 'Hediye güncellenemedi.')
  }
}

async function deleteGiftHandler(request) {
  try {
    const { error, studentId } = await requireParentGiftContext(request)
    if (error) return error

    const requestDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: request.params.giftId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const result = await requestDb.query(`
      DELETE FROM dbo.StudentGifts WHERE id = @id AND student_id = @studentId;
      SELECT @@ROWCOUNT AS affected;
    `)
    if (!result.recordset[0]?.affected) return json(404, { error: 'Hediye bulunamadı.' })
    return json(200, { ok: true })
  } catch (error) {
    return handleError(error, 'deleteGiftHandler', 'Hediye silinemedi.')
  }
}

async function readClaim(studentId, date) {
  const requestDb = await withRequest({
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    date: { type: sql.Date, value: date },
  })
  const result = await requestDb.query(`
    SELECT id, claim_date, source, title, description, emoji, image_url, opened_at, delivered_at, created_at
    FROM dbo.StudentDailyGiftClaims
    WHERE student_id = @studentId AND claim_date = @date;
  `)
  return result.recordset[0] || null
}

// O günün tamamlanması gereken görevleri: taslak/atanmamış olmayan, mola-aktivite-özel ders dışı,
// yeniden planlanmamış görevler. En az bir görev olmalı ve hepsi 'tamamlandi' olmalı.
async function readDayCompletion(studentId, date) {
  const bindings = {
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    date: { type: sql.Date, value: date },
  }
  NON_COUNTED_TASK_TYPES.forEach((type, index) => {
    bindings[`skip${index}`] = { type: sql.NVarChar(40), value: type }
  })
  const skipList = NON_COUNTED_TASK_TYPES.map((_, index) => `@skip${index}`).join(', ')
  const requestDb = await withRequest(bindings)
  const result = await requestDb.query(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'tamamlandi' THEN 1 ELSE 0 END) AS completed
    FROM dbo.Tasks
    WHERE student_id = @studentId AND date = @date AND is_draft = 0 AND is_unscheduled = 0
      AND ISNULL(status, '') <> 'yeniden-planlandi'
      AND ISNULL(task_type, '') NOT IN (${skipList})
      AND NOT (ISNULL(task_type, '') = 'ders-calisma' AND student_teacher_id IS NOT NULL);
  `)
  const row = result.recordset[0] || {}
  const total = Number(row.total) || 0
  const completed = Number(row.completed) || 0
  return { total, completed, allDone: total > 0 && completed === total }
}

async function pickGift(studentId, date) {
  const requestDb = await withRequest({
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    date: { type: sql.Date, value: date },
  })
  const result = await requestDb.query(`
    SELECT TOP 1 ${SELECT_GIFT_COLUMNS},
           CASE WHEN gift_date = @date THEN 'scheduled' ELSE 'pool' END AS pick_source
    FROM dbo.StudentGifts
    WHERE student_id = @studentId AND is_active = 1 AND (gift_date = @date OR gift_date IS NULL)
    ORDER BY CASE WHEN gift_date = @date THEN 0 ELSE 1 END, NEWID();
  `)
  const gift = result.recordset[0]
  if (gift) return { gift, source: gift.pick_source }
  const fallback = DEFAULT_GIFTS[Math.floor(Math.random() * DEFAULT_GIFTS.length)]
  return { gift: { id: null, ...fallback, image_url: null, is_repeatable: true }, source: 'default' }
}

function readDateParam(value) {
  const date = value || istanbulTodayISO()
  if (!DATE_RE.test(date)) return { error: json(400, { error: 'Geçersiz tarih.' }) }
  return { date }
}

// GET panel/daily-gift?date=YYYY-MM-DD — o günün hediye kaydı (yoksa null) + tamamlanma durumu.
async function getDailyGiftHandler(request) {
  try {
    const { error, studentId } = await requireStudentContext(request)
    if (error) return error
    const { error: dateError, date } = readDateParam(request.query.get('date'))
    if (dateError) return dateError

    const [claim, completion] = await Promise.all([readClaim(studentId, date), readDayCompletion(studentId, date)])
    return json(200, { claim: sanitizeClaim(claim), completion })
  } catch (error) {
    return handleError(error, 'getDailyGiftHandler', 'Günlük hediye yüklenemedi.')
  }
}

// POST panel/daily-gift/claim { date } — gün tamamlandıysa o günün hediyesini ayırır (idempotent).
async function claimDailyGiftHandler(request) {
  try {
    const payload = (await request.json().catch(() => null)) || {}
    const { error, studentId } = await requireStudentContext(request, { studentId: payload.studentId })
    if (error) return error
    const { error: dateError, date } = readDateParam(payload.date)
    if (dateError) return dateError
    if (date !== istanbulTodayISO()) {
      return json(400, { error: 'Hediye yalnızca bugünün görevleri için açılabilir.' })
    }

    const existing = await readClaim(studentId, date)
    if (existing) return json(200, { claim: sanitizeClaim(existing), created: false })

    const completion = await readDayCompletion(studentId, date)
    if (!completion.allDone) {
      return json(409, { error: 'Bugünün tüm görevleri henüz tamamlanmadı.', code: 'DAY_NOT_COMPLETE', completion })
    }

    const { gift, source } = await pickGift(studentId, date)
    const insertDb = await withRequest({
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      date: { type: sql.Date, value: date },
      giftId: { type: sql.UniqueIdentifier, value: gift.id },
      source: { type: sql.NVarChar(20), value: source },
      title: { type: sql.NVarChar(120), value: gift.title },
      description: { type: sql.NVarChar(500), value: gift.description || null },
      emoji: { type: sql.NVarChar(16), value: gift.emoji || null },
      imageUrl: { type: sql.NVarChar(1000), value: gift.image_url || null },
    })
    try {
      await insertDb.query(`
        INSERT INTO dbo.StudentDailyGiftClaims (student_id, claim_date, gift_id, source, title, description, emoji, image_url)
        VALUES (@studentId, @date, @giftId, @source, @title, @description, @emoji, @imageUrl);
      `)
    } catch (insertError) {
      // Aynı anda iki istek (ör. iki sekme) — UNIQUE ihlali: diğerinin kaydını döndür.
      if (insertError?.number === 2627 || insertError?.number === 2601) {
        return json(200, { claim: sanitizeClaim(await readClaim(studentId, date)), created: false })
      }
      throw insertError
    }

    if (gift.id && !gift.is_repeatable) {
      const consumeDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: gift.id } })
      await consumeDb.query(`
        UPDATE dbo.StudentGifts SET is_active = 0, updated_at = SYSUTCDATETIME() WHERE id = @id;
      `)
    }

    return json(201, { claim: sanitizeClaim(await readClaim(studentId, date)), created: true })
  } catch (error) {
    return handleError(error, 'claimDailyGiftHandler', 'Hediye hazırlanamadı.')
  }
}

// POST panel/daily-gift/open { date } — kutu açıldı olarak işaretler.
async function openDailyGiftHandler(request) {
  try {
    const payload = (await request.json().catch(() => null)) || {}
    const { error, studentId } = await requireStudentContext(request, { studentId: payload.studentId })
    if (error) return error
    const { error: dateError, date } = readDateParam(payload.date)
    if (dateError) return dateError

    const requestDb = await withRequest({
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      date: { type: sql.Date, value: date },
    })
    await requestDb.query(`
      UPDATE dbo.StudentDailyGiftClaims
      SET opened_at = ISNULL(opened_at, SYSUTCDATETIME())
      WHERE student_id = @studentId AND claim_date = @date;
    `)
    const claim = await readClaim(studentId, date)
    if (!claim) return json(404, { error: 'Bugün için hediye bulunamadı.' })
    return json(200, { claim: sanitizeClaim(claim) })
  } catch (error) {
    return handleError(error, 'openDailyGiftHandler', 'Hediye açılamadı.')
  }
}

// PATCH panel/gifts/claims/{claimId} { delivered } — veli gerçek hediyeyi verdi mi?
async function updateGiftClaimHandler(request) {
  try {
    const payload = (await request.json().catch(() => null)) || {}
    const { error, studentId } = await requireParentGiftContext(request, payload.studentId)
    if (error) return error
    if (payload.delivered === undefined) return json(400, { error: 'Güncellenecek alan bulunamadı.' })

    const requestDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: request.params.claimId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      delivered: { type: sql.Bit, value: Boolean(payload.delivered) },
    })
    const result = await requestDb.query(`
      UPDATE dbo.StudentDailyGiftClaims
      SET delivered_at = CASE WHEN @delivered = 1 THEN ISNULL(delivered_at, SYSUTCDATETIME()) ELSE NULL END,
          -- Veli hediyeyi verdiyse zildeki "açıldı" bildirimi de anlamını yitirir.
          parent_seen_at = CASE WHEN @delivered = 1 THEN ISNULL(parent_seen_at, SYSUTCDATETIME()) ELSE parent_seen_at END
      OUTPUT inserted.id, inserted.claim_date, inserted.source, inserted.title, inserted.description, inserted.emoji,
             inserted.image_url, inserted.opened_at, inserted.delivered_at, inserted.created_at
      WHERE id = @id AND student_id = @studentId;
    `)
    if (!result.recordset[0]) return json(404, { error: 'Hediye kaydı bulunamadı.' })
    return json(200, { claim: sanitizeClaim(result.recordset[0]) })
  } catch (error) {
    return handleError(error, 'updateGiftClaimHandler', 'Hediye kaydı güncellenemedi.')
  }
}

/* ---------------------- Veli zil bildirimi (notifications.js) ---------------------- */
// Öğrenci kutuyu açınca (opened_at) velinin ziline "hediye kutusunu açtı" düşer; veli okuyunca
// (parent_seen_at) ya da hediyeyi "Verildi" işaretleyince listeden çıkar. Migration henüz
// çalışmadıysa (208) zil bozulmasın diye boş döner.
async function fetchParentGiftNotifications({ parentId, limit }) {
  try {
    const requestDb = await withRequest({
      parentId: { type: sql.UniqueIdentifier, value: parentId },
      limit: { type: sql.Int, value: limit },
    })
    const result = await requestDb.query(`
      SELECT TOP (@limit) c.id, c.student_id, c.claim_date, c.title, c.emoji, c.opened_at, c.delivered_at,
             stu.full_name AS student_name
      FROM dbo.StudentDailyGiftClaims c
      INNER JOIN dbo.Users stu ON stu.id = c.student_id AND stu.parent_id = @parentId
      WHERE c.opened_at IS NOT NULL AND c.parent_seen_at IS NULL
      ORDER BY c.opened_at DESC;
    `)
    return result.recordset.map((row) => ({
      id: row.id,
      kind: 'gift',
      action: 'gift_opened',
      createdAt: row.opened_at,
      isRead: false,
      studentId: row.student_id,
      studentName: row.student_name || undefined,
      giftTitle: row.title,
      giftEmoji: row.emoji || '🎁',
      giftDate: toISODate(row.claim_date),
      deliveredAt: row.delivered_at || null,
    }))
  } catch (error) {
    if (error?.number === 208) return []
    throw error
  }
}

async function markParentGiftNotificationsSeen({ parentId, claimId = null }) {
  try {
    const requestDb = await withRequest({
      parentId: { type: sql.UniqueIdentifier, value: parentId },
      claimId: { type: sql.UniqueIdentifier, value: claimId },
    })
    await requestDb.query(`
      UPDATE c SET parent_seen_at = SYSUTCDATETIME()
      FROM dbo.StudentDailyGiftClaims c
      INNER JOIN dbo.Users stu ON stu.id = c.student_id AND stu.parent_id = @parentId
      WHERE c.opened_at IS NOT NULL AND c.parent_seen_at IS NULL
        AND (@claimId IS NULL OR c.id = @claimId);
    `)
  } catch (error) {
    if (error?.number !== 208) throw error
  }
}

module.exports = {
  updateGiftClaimHandler,
  fetchParentGiftNotifications,
  markParentGiftNotificationsSeen,
  listGiftsHandler,
  createGiftHandler,
  updateGiftHandler,
  deleteGiftHandler,
  getDailyGiftHandler,
  claimDailyGiftHandler,
  openDailyGiftHandler,
  NON_COUNTED_TASK_TYPES,
}
