const { sql, withRequest } = require('./db')
const { isConfigError } = require('./config')
const { json } = require('./http')
const { isSessionError } = require('./security')
const { requireStudentContext, requireStudentWriteContext } = require('./studentScope')
const { recordTaskActivities } = require('./taskActivity')
const { sanitizeWrongQuestion, fetchWrongQuestionAnalyses } = require('./progress')
const { isMistakeAnswer, sanitizeAnswers, gradeTestAnswers, pruneCorrectedWrongQuestions } = require('./testGrading')
const { sanitizeMistakePhoto, storeMistakePhoto, WRONG_QUESTION_OUTPUT_COLUMNS } = require('./mistakePhoto')
const { fetchBookletTestIdSet } = require('./mistakeBooklets')
const { CONTAINERS, isBlobRef, parseBlobRef, refFromReadUrl, storeDataUrl, storedMimeType, toReadUrl } = require('./blobStore')
const { getUserBillingState, billingRestrictedResponse } = require('./entitlements')

function toISODate(value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString().slice(0, 10) : value
}

// Seçili testlerin toplam soru sayısını (dbo.ResourceBookTopicTests) sunucu tarafında hesaplar.
// İstemcinin gönderdiği targetQuestionCount'a güvenilmez: eski istemci sürümleri veya bir formda
// testler seçilirken oluşan yarış durumu bu alanı boş/0 gönderebiliyordu, görev soru sayısız
// kalıyordu. Test seçimi olan her görevde gerçek kaynak verisi tek doğru kaynak olsun diye.
async function sumTestQuestionCounts(testIds) {
  if (!Array.isArray(testIds) || !testIds.length) return 0
  const bindings = {}
  const placeholders = testIds.map((id, index) => {
    bindings[`test${index}`] = { type: sql.UniqueIdentifier, value: id }
    return `@test${index}`
  })
  const testsDb = await withRequest(bindings)
  const result = await testsDb.query(`
    SELECT ISNULL(SUM(question_count), 0) AS total FROM dbo.ResourceBookTopicTests WHERE id IN (${placeholders.join(', ')});
  `)
  return result.recordset[0]?.total || 0
}

const HOMEWORK_TASK_TYPE_SET = new Set(['odev', 'soru-bankasi-odevi', 'okul-odevi', 'etkinlik-odevi'])

// Göreve eklenen tek dosya (resim veya PDF), base64 data URL olarak saklanır (bkz.
// add-task-attachment-schema.sql). Uygulamanın geri kalanıyla aynı yaklaşım: blob depolama yok.
const MAX_TASK_ATTACHMENT_MB = 5
const MAX_TASK_ATTACHMENT_LENGTH = Math.ceil((MAX_TASK_ATTACHMENT_MB * 1024 * 1024 * 4) / 3) + 128
const TASK_ATTACHMENT_DATA_URL_PATTERN = /^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,[a-z0-9+/=\s]+$/i

/**
 * Görev dosya ekini doğrular. `url` boş/undefined ise ek yok (silme = null döner).
 * Geçersizse { error }, geçerliyse { url, name } döner.
 */
function sanitizeTaskAttachment(url, name) {
  const value = typeof url === 'string' ? url.trim() : ''
  if (!value) return { url: null, name: null }
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 255) : ''
  // Depodaki mevcut dosya; sahipliği resolveTaskAttachmentRefs doğrular (bkz. o fonksiyon).
  if (parseBlobRef(value)?.container === CONTAINERS.taskAttachments) {
    return { url: value, name: cleanName || 'ek-dosya' }
  }
  if (value.length > MAX_TASK_ATTACHMENT_LENGTH) {
    return { error: `Dosya çok büyük. En fazla ${MAX_TASK_ATTACHMENT_MB} MB olabilir.` }
  }
  if (!TASK_ATTACHMENT_DATA_URL_PATTERN.test(value)) {
    return { error: 'Yalnızca JPG, PNG, WEBP veya PDF dosyası ekleyebilirsiniz.' }
  }
  return { url: value.replace(/\s/g, ''), name: cleanName || 'ek-dosya' }
}

// Göreve birden fazla ek: Tasks.attachments_json = [{ url, name }] (bkz.
// add-task-attachments-json.sql). Eski tek ekli görevler attachment_url/attachment_name'de kalır,
// okurken listenin ilk elemanı sayılır; görev bir sonraki kayıtta yeni kolona taşınır.
const MAX_TASK_ATTACHMENT_COUNT = 5
const MAX_TASK_ATTACHMENTS_TOTAL_MB = 15
const MAX_TASK_ATTACHMENTS_TOTAL_LENGTH = Math.ceil((MAX_TASK_ATTACHMENTS_TOTAL_MB * 1024 * 1024 * 4) / 3)

/** Ek listesini doğrular: { error } ya da { attachments: [{ url, name }] } döner. */
function sanitizeTaskAttachments(list) {
  if (list === null || list === undefined) return { attachments: [] }
  if (!Array.isArray(list)) return { error: 'Geçersiz dosya listesi.' }
  const attachments = []
  for (const item of list) {
    const attachment = sanitizeTaskAttachment(item?.url, item?.name)
    if (attachment.error) return { error: attachment.error }
    if (attachment.url) attachments.push({ url: attachment.url, name: attachment.name })
  }
  if (attachments.length > MAX_TASK_ATTACHMENT_COUNT) {
    return { error: `En fazla ${MAX_TASK_ATTACHMENT_COUNT} dosya ekleyebilirsiniz.` }
  }
  if (attachments.reduce((sum, a) => sum + a.url.length, 0) > MAX_TASK_ATTACHMENTS_TOTAL_LENGTH) {
    return { error: `Dosyaların toplam boyutu en fazla ${MAX_TASK_ATTACHMENTS_TOTAL_MB} MB olabilir.` }
  }
  return { attachments }
}

/**
 * İstek gövdesindeki ek alanlarını normalleştirir: `attachments` (yeni) ya da eski tekil
 * `attachmentUrl`/`attachmentName`. Ek alanı yoksa dokunmaz. Kayıtta liste attachments_json'a
 * yazılır, eski kolonlar boşaltılır. Hata varsa mesajı döner.
 */
function applyTaskAttachmentsPayload(payload) {
  if (!payload) return null
  let result
  if (payload.attachments !== undefined) {
    result = sanitizeTaskAttachments(payload.attachments)
  } else if (payload.attachmentUrl !== undefined) {
    result = sanitizeTaskAttachments([{ url: payload.attachmentUrl, name: payload.attachmentName }])
  } else {
    return null
  }
  if (result.error) return result.error
  payload.attachments = result.attachments
  payload.attachmentUrl = null
  payload.attachmentName = null
  return null
}

function readTaskAttachments(record) {
  if (record.attachments_json) {
    try {
      const parsed = JSON.parse(record.attachments_json)
      if (Array.isArray(parsed)) return parsed.filter((item) => item?.url)
    } catch {
      // bozuk JSON → eski kolona düş
    }
  }
  return record.attachment_url ? [{ url: record.attachment_url, name: record.attachment_name || 'ek-dosya' }] : []
}

// Liste yanıtlarında ekler base64 yerine bu adresle gönderilir (bir görevdeki birkaç MB'lık ek,
// "Bugün"ün 30 günlük biriken görev isteğini dev boyutlara çıkarıyordu). Dosya yalnızca
// görüntülenince getTaskAttachmentHandler'dan iner; formlar bu adresi geri gönderirse
// resolveTaskAttachmentRefs mevcut dosyayla değiştirir.
const TASK_ATTACHMENT_REF_PATTERN = /^\/api\/panel\/tasks\/([0-9a-f-]{36})\/attachments\/(\d+)(?:\?.*)?$/i

function attachmentMimeType(url) {
  const match = /^data:([^;,]+)/.exec(url || '')
  return match ? match[1] : undefined
}

/** sanitizeTask çıktısındaki data URL ekleri indirme adresine çevirir. */
function withAttachmentRefs(task, requestedStudentId) {
  if (!task.attachments?.length) return task
  const query = requestedStudentId ? `?studentId=${encodeURIComponent(requestedStudentId)}` : ''
  return {
    ...task,
    attachments: task.attachments.map((attachment, index) => (
      attachment.url.startsWith('data:')
        ? { url: `/api/panel/tasks/${task.id}/attachments/${index}${query}`, name: attachment.name, mimeType: attachmentMimeType(attachment.url) }
        : attachment
    )),
  }
}

/**
 * payload.attachments içindeki indirme adreslerini (bkz. withAttachmentRefs) aynı öğrencinin
 * görevindeki gerçek data URL'lerle değiştirir. Bulunamayan referans listeden düşer.
 */
async function resolveTaskAttachmentRefs(payload, studentId) {
  if (!Array.isArray(payload?.attachments)) return
  // Depo referansı / SAS adresi yalnızca bu öğrencinin klasöründeyse kabul edilir; aksi halde
  // başka bir öğrencinin dosyasına erişim yolu açılırdı.
  const ownPrefix = `${String(studentId).toLowerCase()}/`
  payload.attachments = payload.attachments.flatMap((item) => {
    const url = typeof item?.url === 'string' ? item.url : ''
    const ref = isBlobRef(url) ? url : refFromReadUrl(url, CONTAINERS.taskAttachments)
    if (!ref) return [item]
    const parsed = parseBlobRef(ref)
    return parsed?.container === CONTAINERS.taskAttachments && parsed.blobName.startsWith(ownPrefix) ? [{ ...item, url: ref }] : []
  })
  const refs = payload.attachments
    .map((item) => TASK_ATTACHMENT_REF_PATTERN.exec(typeof item?.url === 'string' ? item.url : ''))
  const taskIds = [...new Set(refs.filter(Boolean).map((match) => match[1].toLowerCase()))]
  if (!taskIds.length) return

  const bindings = { studentId: { type: sql.UniqueIdentifier, value: studentId } }
  taskIds.forEach((id, index) => {
    bindings[`ref${index}`] = { type: sql.UniqueIdentifier, value: id }
  })
  const requestDb = await withRequest(bindings)
  const result = await requestDb.query(`
    SELECT id, attachment_url, attachment_name, attachments_json FROM dbo.Tasks
    WHERE student_id = @studentId AND id IN (${taskIds.map((_, index) => `@ref${index}`).join(', ')});
  `)
  const attachmentsByTask = new Map(result.recordset.map((record) => [String(record.id).toLowerCase(), readTaskAttachments(record)]))

  payload.attachments = payload.attachments.flatMap((item, index) => {
    const match = refs[index]
    if (!match) return [item]
    const stored = attachmentsByTask.get(match[1].toLowerCase())?.[Number(match[2])]
    return stored ? [{ url: stored.url, name: item.name || stored.name }] : []
  })
}

/** applyTaskAttachmentsPayload'dan sonra: yeni (data URL) ekleri depoya yükler, referansla değiştirir. */
async function storeTaskAttachmentFiles(payload, studentId) {
  if (!Array.isArray(payload?.attachments)) return
  payload.attachments = await Promise.all(payload.attachments.map(async (attachment) => ({
    ...attachment,
    url: await storeDataUrl(attachment.url, { container: CONTAINERS.taskAttachments, prefix: studentId }),
  })))
}

async function getTaskAttachmentHandler(request) {
  try {
    const { error, studentId } = await requireStudentContext(request)
    if (error) {
      return error
    }

    const requestDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: request.params.taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const result = await requestDb.query(`
      SELECT attachment_url, attachment_name, attachments_json FROM dbo.Tasks
      WHERE id = @id AND student_id = @studentId;
    `)
    const attachment = result.recordset[0] ? readTaskAttachments(result.recordset[0])[Number(request.params.index)] : null
    if (attachment && isBlobRef(attachment.url)) {
      return { status: 302, headers: { Location: toReadUrl(attachment.url), 'Cache-Control': 'private, no-store' } }
    }
    const match = attachment ? /^data:([^;,]+);base64,(.*)$/s.exec(attachment.url) : null
    if (!match) {
      return json(404, { error: 'Dosya bulunamadı.' })
    }

    return {
      status: 200,
      headers: {
        'Content-Type': match[1],
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(attachment.name || 'ek-dosya')}`,
        'Cache-Control': 'private, max-age=3600',
      },
      body: Buffer.from(match[2], 'base64'),
    }
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('getTaskAttachmentHandler failed', error)
    return json(500, { error: 'Dosya yüklenemedi.' })
  }
}

function sanitizeTask(record) {
  return {
    id: record.id,
    studentId: record.student_id,
    isDraft: Boolean(record.is_draft),
    isUnscheduled: Boolean(record.is_unscheduled),
    date: toISODate(record.date),
    assignedDate: toISODate(record.assigned_date) || undefined,
    title: record.title,
    taskType: record.task_type,
    // Ödev/görev tekilleştirme: ödev-tipi her görev kendi başına bir "ödev"dir; bağlı eski
    // Homeworks satırı olmasa bile homeworkId = görevin kendi id'si (böylece Ödevlerim /
    // öğretmen paneli ödev makinesi tek yoldan çalışır).
    homeworkId: HOMEWORK_TASK_TYPE_SET.has(record.task_type)
      ? record.id
      : record.homework_id || undefined,
    subject: record.subject || undefined,
    subjectId: record.subject_id || undefined,
    topic: record.topic || undefined,
    startTime: record.start_time,
    endTime: record.end_time,
    durationMinutes: record.duration_minutes,
    timerStartedAt: record.timer_started_at,
    timerStoppedAt: record.timer_stopped_at,
    timerElapsedSeconds: record.timer_elapsed_seconds ?? undefined,
    // Öğrencinin göreve başladığı saat (HH:MM) — yalnızca not; süre hesabında kullanılmaz.
    actualStartTime: record.actual_start_time ? String(record.actual_start_time).trim() : undefined,
    targetQuestionCount: record.target_question_count ?? undefined,
    completedQuestionCount: record.completed_question_count ?? undefined,
    targetPageCount: record.target_page_count ?? undefined,
    completedPageCount: record.completed_page_count ?? undefined,
    currentPageNumber: record.current_page_number ?? undefined,
    priority: record.priority,
    status: record.status,
    description: record.description || undefined,
    parentNote: record.parent_note || undefined,
    createdBy: record.created_by,
    createdByUserId: record.created_by_user_id || undefined,
    // Haftalık plan etiketi için görevi ekleyen kişinin adı. Öncelik: doğrudan
    // created_by_user_id → Users. O yoksa (eski satır) rol bazında düş — hepsi geçmişe dönük:
    //  - öğretmen: student_teacher_id → StudentTeachers.teacher_full_name; yoksa görevin
    //    kaynağını takip eden öğretmen (StudentTeacherResourceBooks).
    //  - ebeveyn:  öğrencinin bağlı velisi (Users.parent_id).
    //  - öğrenci:  öğrencinin kendi adı.
    createdByName:
      record.created_by_full_name ||
      (record.created_by === 'ogretmen'
        ? record.teacher_full_name || record.resource_teacher_name
        : record.created_by === 'ebeveyn'
          ? record.parent_full_name
          : record.created_by === 'ogrenci'
            ? record.student_full_name
            : null) ||
      undefined,
    notes: record.notes || undefined,
    completedAt: record.completed_at,
    // Öğretmenin sonucu "kontrol edildi" işareti (bkz. add-task-teacher-review-schema.sql).
    reviewedAt: record.reviewed_at || undefined,
    reviewedByName: record.reviewed_by_full_name || undefined,
    rescheduledFrom: record.rescheduled_from,
    rescheduledTo: record.rescheduled_to,
    rescheduleReason: record.reschedule_reason,
    correctCount: record.correct_count ?? undefined,
    wrongCount: record.wrong_count ?? undefined,
    blankCount: record.blank_count ?? undefined,
    difficulty: record.difficulty || undefined,
    emotion: record.emotion || undefined,
    reflectionAnswers: record.reflection_answers_json ? JSON.parse(record.reflection_answers_json) : undefined,
    completedSubGoals: record.completed_sub_goals_json ? JSON.parse(record.completed_sub_goals_json) : [],
    resourceBookId: record.resource_book_id || undefined,
    resourceBookName: record.resource_book_name || undefined,
    schoolResourceId: record.school_resource_id || undefined,
    schoolResourceName: record.school_resource_name || undefined,
    schoolResourceImageUrl: toReadUrl(record.school_resource_image_url) || undefined,
    studentTeacherId: record.student_teacher_id || undefined,
    teacherFullName: record.teacher_full_name || undefined,
    resourceType: record.resource_type || undefined,
    attachments: readTaskAttachments(record).map((attachment) => ({
      url: toReadUrl(attachment.url),
      name: attachment.name,
      mimeType: storedMimeType(attachment.url),
    })),
    hasAnswerKey: record.has_answer_key === null || record.has_answer_key === undefined ? undefined : Boolean(record.has_answer_key),
    contentMode: record.resource_book_content_mode || undefined,
    publisherName: record.publisher_name || undefined,
    selectedTestIds: record.selected_test_ids_json ? JSON.parse(record.selected_test_ids_json) : undefined,
    answers: record.answers_json ? JSON.parse(record.answers_json) : undefined,
    testResults: record.test_results_json ? JSON.parse(record.test_results_json) : undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  }
}

// Ödev/görev tekilleştirme (Faz 1): "Ödev" artık ayrı bir dbo.Homeworks satırı değil, ders-tipi
// dbo.Tasks satırının kendisi. Görev ilerlemesi/durumu/tarihi zaten Tasks üzerinde tutulduğundan
// senkronlanacak ikinci kayıt yok — bu fonksiyonlar geriye dönük çağrı uyumluluğu için no-op.
async function syncHomeworkCompletion() {}
async function syncHomeworkQuestionTotal() {}

const SELECT_TASK = `
  SELECT t.id, t.student_id, t.is_draft, t.is_unscheduled, t.date, t.assigned_date, t.title, t.task_type, t.homework_id,
         t.subject, t.subject_id, t.topic, t.start_time, t.end_time, t.duration_minutes,
         t.timer_started_at, t.timer_stopped_at, t.timer_elapsed_seconds, t.actual_start_time,
         t.target_question_count, t.completed_question_count, t.target_page_count, t.completed_page_count,
         t.current_page_number, t.priority, t.status, t.description, t.parent_note, t.created_by, t.created_by_user_id,
         t.notes, t.completed_at, t.rescheduled_from, t.rescheduled_to, t.reschedule_reason, t.correct_count, t.wrong_count,
         t.blank_count, t.difficulty, t.emotion, t.reflection_answers_json, t.completed_sub_goals_json,
         t.resource_book_id, t.selected_test_ids_json, t.answers_json, t.test_results_json, rb.name AS resource_book_name, rb.resource_type, rb.has_answer_key, rb.content_mode AS resource_book_content_mode, p.name AS publisher_name,
         t.school_resource_id, scr.name AS school_resource_name, scr.image_url AS school_resource_image_url,
         t.attachment_url, t.attachment_name, t.attachments_json,
         t.student_teacher_id, st.teacher_full_name, cbu.full_name AS created_by_full_name,
         t.reviewed_at, rvu.full_name AS reviewed_by_full_name,
         stu.full_name AS student_full_name, par.full_name AS parent_full_name,
         (SELECT TOP 1 rst.teacher_full_name
            FROM dbo.StudentTeacherResourceBooks strb
            JOIN dbo.StudentTeachers rst ON rst.id = strb.teacher_id
            WHERE strb.resource_book_id = t.resource_book_id AND rst.student_id = t.student_id
         ) AS resource_teacher_name,
         t.created_at, t.updated_at
  FROM dbo.Tasks t
  LEFT JOIN dbo.ResourceBooks rb ON rb.id = t.resource_book_id
  LEFT JOIN dbo.Publishers p ON p.id = rb.publisher_id
  LEFT JOIN dbo.SchoolClassResources scr ON scr.id = t.school_resource_id
  LEFT JOIN dbo.StudentTeachers st ON st.id = t.student_teacher_id
  LEFT JOIN dbo.Users cbu ON cbu.id = t.created_by_user_id
  LEFT JOIN dbo.Users rvu ON rvu.id = t.reviewed_by_user_id
  LEFT JOIN dbo.Users stu ON stu.id = t.student_id
  LEFT JOIN dbo.Users par ON par.id = stu.parent_id
`

// Maps camelCase payload keys to { column, bind(requestDb, key, value) } for generic insert/update.
const FIELD_MAP = {
  title: (v) => ({ column: 'title', type: sql.NVarChar(200), value: v }),
  taskType: (v) => ({ column: 'task_type', type: sql.NVarChar(40), value: v }),
  subject: (v) => ({ column: 'subject', type: sql.NVarChar(100), value: v || null }),
  subjectId: (v) => ({ column: 'subject_id', type: sql.UniqueIdentifier, value: v || null }),
  topic: (v) => ({ column: 'topic', type: sql.NVarChar(200), value: v || null }),
  date: (v) => ({ column: 'date', type: sql.Date, value: v }),
  assignedDate: (v) => ({ column: 'assigned_date', type: sql.Date, value: v || null }),
  isUnscheduled: (v) => ({ column: 'is_unscheduled', type: sql.Bit, value: Boolean(v) }),
  startTime: (v) => ({ column: 'start_time', type: sql.Char(5), value: v || null }),
  endTime: (v) => ({ column: 'end_time', type: sql.Char(5), value: v || null }),
  durationMinutes: (v) => ({ column: 'duration_minutes', type: sql.Int, value: Number(v) || 0 }),
  timerStartedAt: (v) => ({ column: 'timer_started_at', type: sql.DateTime2, value: v || null }),
  timerStoppedAt: (v) => ({ column: 'timer_stopped_at', type: sql.DateTime2, value: v || null }),
  timerElapsedSeconds: (v) => ({ column: 'timer_elapsed_seconds', type: sql.Int, value: v === null ? null : Math.max(0, Number(v) || 0) }),
  actualStartTime: (v) => ({ column: 'actual_start_time', type: sql.Char(5), value: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : null }),
  targetQuestionCount: (v) => ({ column: 'target_question_count', type: sql.Int, value: v === null ? null : Number(v) }),
  completedQuestionCount: (v) => ({ column: 'completed_question_count', type: sql.Int, value: v === null ? null : Number(v) }),
  targetPageCount: (v) => ({ column: 'target_page_count', type: sql.Int, value: v === null ? null : Number(v) }),
  completedPageCount: (v) => ({ column: 'completed_page_count', type: sql.Int, value: v === null ? null : Number(v) }),
  currentPageNumber: (v) => ({ column: 'current_page_number', type: sql.Int, value: v === null ? null : Number(v) }),
  priority: (v) => ({ column: 'priority', type: sql.NVarChar(20), value: v }),
  status: (v) => ({ column: 'status', type: sql.NVarChar(30), value: v }),
  description: (v) => ({ column: 'description', type: sql.NVarChar(1000), value: v || null }),
  attachmentUrl: (v) => ({ column: 'attachment_url', type: sql.NVarChar(sql.MAX), value: v || null }),
  attachmentName: (v) => ({ column: 'attachment_name', type: sql.NVarChar(255), value: v || null }),
  attachments: (v) => ({ column: 'attachments_json', type: sql.NVarChar(sql.MAX), value: v && v.length ? JSON.stringify(v) : null }),
  parentNote: (v) => ({ column: 'parent_note', type: sql.NVarChar(1000), value: v || null }),
  createdBy: (v) => ({ column: 'created_by', type: sql.NVarChar(20), value: v }),
  createdByUserId: (v) => ({ column: 'created_by_user_id', type: sql.UniqueIdentifier, value: v || null }),
  notes: (v) => ({ column: 'notes', type: sql.NVarChar(1000), value: v || null }),
  completedAt: (v) => ({ column: 'completed_at', type: sql.DateTime2, value: v || null }),
  rescheduledFrom: (v) => ({ column: 'rescheduled_from', type: sql.NVarChar(50), value: v || null }),
  rescheduledTo: (v) => ({ column: 'rescheduled_to', type: sql.NVarChar(50), value: v || null }),
  rescheduleReason: (v) => ({ column: 'reschedule_reason', type: sql.NVarChar(500), value: v || null }),
  correctCount: (v) => ({ column: 'correct_count', type: sql.Int, value: v === null ? null : Number(v) }),
  wrongCount: (v) => ({ column: 'wrong_count', type: sql.Int, value: v === null ? null : Number(v) }),
  blankCount: (v) => ({ column: 'blank_count', type: sql.Int, value: v === null ? null : Number(v) }),
  difficulty: (v) => ({ column: 'difficulty', type: sql.NVarChar(30), value: v || null }),
  emotion: (v) => ({ column: 'emotion', type: sql.NVarChar(30), value: v || null }),
  reflectionAnswers: (v) => ({ column: 'reflection_answers_json', type: sql.NVarChar(sql.MAX), value: v ? JSON.stringify(v) : null }),
  completedSubGoals: (v) => ({ column: 'completed_sub_goals_json', type: sql.NVarChar(sql.MAX), value: v ? JSON.stringify(v) : null }),
  isDraft: (v) => ({ column: 'is_draft', type: sql.Bit, value: Boolean(v) }),
  resourceBookId: (v) => ({ column: 'resource_book_id', type: sql.UniqueIdentifier, value: v || null }),
  schoolResourceId: (v) => ({ column: 'school_resource_id', type: sql.UniqueIdentifier, value: v || null }),
  studentTeacherId: (v) => ({ column: 'student_teacher_id', type: sql.UniqueIdentifier, value: v || null }),
  selectedTestIds: (v) => ({ column: 'selected_test_ids_json', type: sql.NVarChar(sql.MAX), value: v && v.length ? JSON.stringify(v) : null }),
  answers: (v) => ({ column: 'answers_json', type: sql.NVarChar(sql.MAX), value: v ? JSON.stringify(v) : null }),
  testResults: (v) => ({ column: 'test_results_json', type: sql.NVarChar(sql.MAX), value: v ? JSON.stringify(v) : null }),
}

const STUDENT_ACTIVITY_ACTOR_ROLE = 'ogrenci'
const SYSTEM_ACTIVITY_ACTOR_ROLE = 'sistem'
// Görevi ekleyen rolü (Tasks.created_by). Kopyalama/yeniden planlama bu değeri orijinalden taşır.
const VALID_CREATOR_ROLES = new Set(['ebeveyn', 'ogrenci', 'ogretmen', 'koc', 'sistem'])

// Haftalık plandaki bir görevin "tanımı": kim/ne/ne zaman/hangi kaynak. Bu alanlara dokunmak
// görevi düzenlemek demektir ve yalnızca görevi ekleyen (ya da veli) yapabilir. Listede olmayan
// alanlar (status, timer_*, answers, correct/wrong/blank, difficulty, emotion, completed_sub_goals…)
// öğrencinin kendi ilerlemesidir; onları görevi kim eklemiş olursa olsun öğrenci güncelleyebilir.
const PLAN_DEFINITION_FIELDS = new Set([
  'title',
  'taskType',
  'subject',
  'subjectId',
  'topic',
  'date',
  'assignedDate',
  'isUnscheduled',
  'startTime',
  'endTime',
  'durationMinutes',
  'priority',
  'description',
  'attachmentUrl',
  'attachmentName',
  'attachments',
  'parentNote',
  'isDraft',
  'targetQuestionCount',
  'targetPageCount',
  'resourceBookId',
  'schoolResourceId',
  'studentTeacherId',
  'selectedTestIds',
])
const DONE_STATUSES = new Set(['tamamlandi', 'kismen-tamamlandi'])
const BREAK_TASK_TYPES = new Set(['mola', 'dinlenme', 'yemek', 'yemek-dinlenme'])
// "Diğer" kategorisindeki (ders dışı) görev türleri: mola/yemek + serbest zaman/spor/sosyal
// aktivite. Bu türlerde "tamamlama" kavramı anlamlı olmadığından, süresi geçince otomatik
// 'tamamlandi' yapılır ve biriken ("Gecikti") görev olarak sayılmazlar.
const AUTO_COMPLETE_TASK_TYPES = new Set([
  ...BREAK_TASK_TYPES,
  'serbest-zaman',
  'spor',
  'sosyal-aktivite',
])
const PRIVATE_LESSON_TASK_TYPE = 'ozel-ders'

// Ebeveynin "Özel Ders" görevi için gönderdiği student_teacher_id'nin gerçekten bu öğrenciye
// bağlı, aktif ve özel öğretmen türünde bir kayıt olduğunu doğrular; aksi halde ebeveyn başka
// bir öğrencinin öğretmenine görev sızdırabilir. Ders adı da buradan (istemciden değil) alınır.
async function resolveActiveParentPrivateTeacher(studentId, studentTeacherId) {
  const requestDb = await withRequest({
    studentTeacherId: { type: sql.UniqueIdentifier, value: studentTeacherId },
    studentId: { type: sql.UniqueIdentifier, value: studentId },
  })
  const result = await requestDb.query(`
    SELECT st.id, st.subject_id, s.name AS subject_name
    FROM dbo.StudentTeachers st
    LEFT JOIN dbo.Subjects s ON s.id = st.subject_id
    WHERE st.id = @studentTeacherId AND st.student_id = @studentId
      AND st.teacher_type = 'ozel_ogretmen' AND st.is_active = 1;
  `)
  return result.recordset[0] || null
}

// Bu proje şimdilik yalnızca TR kullanıcıları için çalışıyor; sunucu (Azure Functions) UTC'de
// koşuyor ama date/start_time/end_time kolonları TR yerel duvar saati olarak saklanıyor.
// TR, 2016'dan beri yaz saati uygulamıyor, bu yüzden sabit +3 saatlik ofset güvenli.
const TR_UTC_OFFSET_MS = 3 * 60 * 60 * 1000

// Süresi (date + end_time) geçmiş ama hâlâ 'bekliyor' durumundaki "Diğer" kategorisi
// görevlerini (mola/dinlenme/yemek + serbest zaman/spor/sosyal aktivite) otomatik
// 'tamamlandi' yapar ve bunu 'sistem' aktörüyle loglar; böylece "İşlem Logları" panelinde
// öğrencinin kendisinin mi yoksa sürenin dolmasıyla sistemin mi bitirdiği ayırt edilebilir.
// Öğrencinin "Bitir" butonuyla yaptığı manuel tamamlama zaten
// recordStudentTaskUpdateActivities üzerinden 'ogrenci' aktörüyle loglanıyor.
//
// Perf: eskiden listTasksHandler ana sorgudan ÖNCE ayrı bir SELECT atıyordu (her görev
// listesi yüklemesinde + her 30sn poll'de +1 seri DB round-trip, Basic tier'da ~0.7s).
// Artık zaten çekilmiş `rows` (SELECT_TASK çıktısı) üzerinden çalışır: süresi geçmiş görev
// yoksa hiç DB'ye gitmez; varsa UPDATE + log atıp `rows`'u yerinde günceller (yanıt
// tamamlanmayı yansıtsın).
async function autoCompleteExpiredBreakRows(rows, { studentId, isDraft }) {
  if (isDraft || !rows || !rows.length) return

  const nowLocal = new Date(Date.now() + TR_UTC_OFFSET_MS)
  const todayLocalDate = nowLocal.toISOString().slice(0, 10)
  const nowLocalTime = nowLocal.toISOString().slice(11, 16)

  const expired = rows.filter((row) => {
    if (row.status !== 'bekliyor') return false
    if (!AUTO_COMPLETE_TASK_TYPES.has(row.task_type)) return false
    const rowDate = toISODate(row.date)
    if (rowDate < todayLocalDate) return true
    if (rowDate === todayLocalDate) return row.end_time <= nowLocalTime
    return false
  })

  if (!expired.length) return

  const completedAt = new Date().toISOString()

  // Batch the update and the activity log insert into one round-trip each
  // instead of two round-trips per expired row.
  const updateBindings = {
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    completedAt: { type: sql.DateTime2, value: completedAt },
  }
  const idParamNames = expired.map((row, index) => {
    const paramName = `id${index}`
    updateBindings[paramName] = { type: sql.UniqueIdentifier, value: row.id }
    return `@${paramName}`
  })

  const updateDb = await withRequest(updateBindings)
  // dbo.Tasks has an enabled trigger (TR_Tasks_SetUpdatedAt), and SQL Server rejects
  // "OUTPUT ... " without an INTO target on triggered tables — so the ids have to land
  // in a table variable first and get SELECTed back out as a separate statement.
  const updateResult = await updateDb.query(`
    DECLARE @UpdatedIds TABLE (id UNIQUEIDENTIFIER);
    UPDATE dbo.Tasks
    SET status = 'tamamlandi', completed_at = @completedAt
    OUTPUT INSERTED.id INTO @UpdatedIds
    WHERE id IN (${idParamNames.join(', ')}) AND student_id = @studentId AND status = 'bekliyor';
    SELECT id FROM @UpdatedIds;
  `)

  const updatedIds = new Set(updateResult.recordset.map((updatedRow) => updatedRow.id))
  const completedRows = expired.filter((row) => updatedIds.has(row.id))
  if (!completedRows.length) return

  // Zaten çekilmiş satırları yerinde güncelle ki bu yanıt tamamlanmayı yansıtsın
  // (eskiden autoComplete ana SELECT'ten önce koştuğu için SELECT taze durumu görüyordu).
  const completedAtDate = new Date(completedAt)
  completedRows.forEach((row) => {
    row.status = 'tamamlandi'
    row.completed_at = completedAtDate
  })

  const baseTime = Date.now()
  const activityBindings = {
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    actorRole: { type: sql.NVarChar(20), value: SYSTEM_ACTIVITY_ACTOR_ROLE },
  }
  const activityValuesSql = completedRows
    .map((row, index) => {
      activityBindings[`taskId${index}`] = { type: sql.UniqueIdentifier, value: row.id }
      activityBindings[`metadataJson${index}`] = {
        type: sql.NVarChar(sql.MAX),
        value: JSON.stringify({
          taskTitle: row.title || 'Görev',
          taskSummary: row.title || 'Görev',
          taskType: row.task_type,
          subject: row.subject || undefined,
          taskDate: toISODate(row.date),
          startTime: row.start_time,
          previousStatus: 'bekliyor',
          nextStatus: 'tamamlandi',
          auto: true,
        }),
      }
      activityBindings[`createdAt${index}`] = { type: sql.DateTime2, value: new Date(baseTime + index) }
      return `(@studentId, @taskId${index}, 'task_completed', @actorRole, NULL, @metadataJson${index}, @createdAt${index})`
    })
    .join(',\n')

  try {
    const activityDb = await withRequest(activityBindings)
    await activityDb.query(`
      INSERT INTO dbo.TaskActivityLogs (student_id, task_id, action, actor_role, actor_user_id, metadata_json, created_at)
      VALUES ${activityValuesSql};
    `)
  } catch (error) {
    if (error.number !== 208) {
      console.warn('autoCompleteExpiredBreakRows activity log skipped', error)
    }
  }
}

function hasPayloadField(payload, key) {
  return Object.prototype.hasOwnProperty.call(payload || {}, key)
}

function getDescriptionLines(task) {
  return (task?.description || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function getTaskSummary(task) {
  return getDescriptionLines(task)[0] || task?.title || 'Görev'
}

function valuesDiffer(previousValue, nextValue) {
  if (previousValue instanceof Date || nextValue instanceof Date) {
    const previousTime = previousValue ? new Date(previousValue).getTime() : null
    const nextTime = nextValue ? new Date(nextValue).getTime() : null
    return previousTime !== nextTime
  }

  return previousValue !== nextValue
}

function taskActivityMetadata(task, previousTask, extra = {}) {
  return {
    taskTitle: task.title || 'Görev',
    taskSummary: getTaskSummary(task),
    taskDate: task.date,
    startTime: task.startTime,
    taskType: task.taskType,
    subject: task.subject,
    previousStatus: previousTask?.status,
    nextStatus: task.status,
    ...extra,
  }
}

function buildProgressDetail(task) {
  if (task.completedQuestionCount !== undefined) {
    const target = task.targetQuestionCount ? ` / ${task.targetQuestionCount}` : ''
    return `${task.completedQuestionCount}${target} soru`
  }

  if (task.completedPageCount !== undefined) {
    const target = task.targetPageCount ? ` / ${task.targetPageCount}` : ''
    return `${task.completedPageCount}${target} sayfa`
  }

  return ''
}

function buildTaskUpdateActivities(previousTask, nextTask, payload) {
  const entries = []
  const timerStarted = hasPayloadField(payload, 'timerStartedAt') && nextTask.timerStartedAt && valuesDiffer(previousTask.timerStartedAt, nextTask.timerStartedAt)
  const timerStopped = hasPayloadField(payload, 'timerStoppedAt') && nextTask.timerStoppedAt && valuesDiffer(previousTask.timerStoppedAt, nextTask.timerStoppedAt)
  const statusChanged = previousTask.status !== nextTask.status
  const completedNow = DONE_STATUSES.has(nextTask.status) && (statusChanged || (!previousTask.completedAt && nextTask.completedAt))

  if (timerStarted) {
    entries.push({
      action: 'timer_started',
      metadata: taskActivityMetadata(nextTask, previousTask),
    })
  }

  if (statusChanged && nextTask.status === 'devam-ediyor' && !timerStarted) {
    entries.push({
      action: 'task_started',
      metadata: taskActivityMetadata(nextTask, previousTask),
    })
  }

  if (completedNow) {
    entries.push({
      action: nextTask.status === 'kismen-tamamlandi' ? 'task_partially_completed' : 'task_completed',
      metadata: taskActivityMetadata(nextTask, previousTask, {
        detail: buildProgressDetail(nextTask),
        completedQuestionCount: nextTask.completedQuestionCount,
        completedPageCount: nextTask.completedPageCount,
        elapsedSeconds: nextTask.timerElapsedSeconds,
      }),
    })
  }

  if (timerStopped) {
    entries.push({
      action: 'timer_stopped',
      metadata: taskActivityMetadata(nextTask, previousTask, {
        elapsedSeconds: nextTask.timerElapsedSeconds,
      }),
    })
  }

  if (statusChanged && nextTask.status === 'bekliyor' && DONE_STATUSES.has(previousTask.status)) {
    entries.push({
      action: 'task_reopened',
      metadata: taskActivityMetadata(nextTask, previousTask),
    })
  }

  if (statusChanged && nextTask.status === 'yardim-bekliyor') {
    entries.push({
      action: 'help_requested',
      metadata: taskActivityMetadata(nextTask, previousTask),
    })
  }

  if (statusChanged && nextTask.status === 'yeniden-planlandi') {
    entries.push({
      action: 'task_rescheduled',
      metadata: taskActivityMetadata(nextTask, previousTask, {
        detail: nextTask.rescheduledTo ? `${nextTask.rescheduledTo} zamanına taşındı` : '',
      }),
    })
  }

  const questionProgressChanged =
    hasPayloadField(payload, 'completedQuestionCount') &&
    valuesDiffer(previousTask.completedQuestionCount, nextTask.completedQuestionCount)
  const pageProgressChanged =
    hasPayloadField(payload, 'completedPageCount') &&
    valuesDiffer(previousTask.completedPageCount, nextTask.completedPageCount)

  if (!completedNow && (questionProgressChanged || pageProgressChanged)) {
    entries.push({
      action: 'progress_updated',
      metadata: taskActivityMetadata(nextTask, previousTask, {
        detail: buildProgressDetail(nextTask),
        completedQuestionCount: nextTask.completedQuestionCount,
        completedPageCount: nextTask.completedPageCount,
      }),
    })
  }

  return entries
}

async function recordStudentTaskUpdateActivities({ previousRecord, nextRecord, payload, actorRole, actorId }) {
  if (actorRole !== STUDENT_ACTIVITY_ACTOR_ROLE || !previousRecord || !nextRecord) return

  const previousTask = sanitizeTask(previousRecord)
  const nextTask = sanitizeTask(nextRecord)
  const entries = buildTaskUpdateActivities(previousTask, nextTask, payload)

  await recordTaskActivities({
    studentId: nextTask.studentId,
    taskId: nextTask.id,
    actorRole,
    actorUserId: actorId,
    entries,
  })
}

async function listTasksHandler(request) {
  try {
    const { error, studentId } = await requireStudentContext(request)
    if (error) {
      return error
    }

    const date = request.query.get('date')
    const from = request.query.get('from')
    const to = request.query.get('to')
    const isDraft = request.query.get('isDraft') === 'true'
    const unscheduledOnly = request.query.get('unscheduled') === 'true'
    const toListTask = (record) => withAttachmentRefs(sanitizeTask(record), request.query.get('studentId'))

    // Ödev/görev tekilleştirme (Faz 2): bir güne/saate atanmamış ders-tipi görevler ("Atanmamış
    // Görevler"). Takvimde görünmezler; Haftalık Plan sayfasındaki ayrı bir bölümden yönetilirler.
    if (unscheduledOnly) {
      const requestDb = await withRequest({
        studentId: { type: sql.UniqueIdentifier, value: studentId },
        isDraft: { type: sql.Bit, value: isDraft },
      })
      const result = await requestDb.query(`
        ${SELECT_TASK}
        WHERE t.student_id = @studentId AND t.is_draft = @isDraft AND t.is_unscheduled = 1
        ORDER BY t.assigned_date ASC, t.created_at ASC;
      `)

      return json(200, { tasks: result.recordset.map(toListTask) })
    }

    // Geçmiş günlerin tamamlanmamış görevlerini tek istekte listelemek için (bkz. TodayPage
    // history fetch) tekil "date" yerine "from"/"to" aralığı da kabul edilir. Aralık modunda
    // otomatik tamamlama çalıştırılmaz: geçmiş günler için bu kontrol anlamsızdır ve
    // bugünün süresi dolan molaları zaten ayrı bir "date" isteğiyle/periyodik yenilemeyle işlenir.
    if (from && to) {
      const requestDb = await withRequest({
        studentId: { type: sql.UniqueIdentifier, value: studentId },
        from: { type: sql.Date, value: from },
        to: { type: sql.Date, value: to },
        isDraft: { type: sql.Bit, value: isDraft },
      })
      const result = await requestDb.query(`
        ${SELECT_TASK}
        WHERE t.student_id = @studentId AND t.date BETWEEN @from AND @to AND t.is_draft = @isDraft
        ORDER BY t.date ASC, t.start_time ASC, t.created_at ASC;
      `)

      return json(200, { tasks: result.recordset.map(toListTask) })
    }

    if (!date) {
      return json(400, { error: 'Tarih zorunludur.' })
    }

    const requestDb = await withRequest({
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      date: { type: sql.Date, value: date },
      isDraft: { type: sql.Bit, value: isDraft },
    })
    const result = await requestDb.query(`
      ${SELECT_TASK}
      WHERE t.student_id = @studentId AND t.date = @date AND t.is_draft = @isDraft
        AND t.is_unscheduled = 0
      ORDER BY t.start_time ASC, t.created_at ASC;
    `)

    // Süresi geçmiş mola/serbest zaman görevlerini otomatik tamamla — çekilen satırlar
    // üzerinden çalışır, süresi geçen yoksa ek DB isteği atmaz.
    await autoCompleteExpiredBreakRows(result.recordset, { studentId, isDraft })

    return json(200, { tasks: result.recordset.map(toListTask) })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('listTasksHandler failed', error)
    return json(500, { error: 'Görevler yüklenemedi.' })
  }
}

async function getTaskHandler(request) {
  try {
    const { error, studentId } = await requireStudentContext(request)
    if (error) {
      return error
    }

    const taskId = request.params.taskId
    const requestDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const result = await requestDb.query(`
      ${SELECT_TASK}
      WHERE t.id = @id AND t.student_id = @studentId;
    `)

    if (!result.recordset[0]) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    return json(200, { task: sanitizeTask(result.recordset[0]) })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('getTaskHandler failed', error)
    return json(500, { error: 'Görev yüklenemedi.' })
  }
}

async function createTaskHandler(request) {
  try {
    const payload = await request.json().catch(() => null)
    const { error, studentId, actorRole, actorId } = await requireStudentWriteContext(request, {
      studentId: payload?.studentId,
    })
    if (error) {
      return error
    }

    // Ödeme gecikmesi salt-görüntüleme moduna düştüyse yeni görev eklenemez.
    if ((await getUserBillingState(studentId)) === 'restricted') {
      return billingRestrictedResponse()
    }

    // "… ekledi" etiketi + düzenleme yetkisi created_by'ye dayanır. Kopyalama ("geçen haftayı
    // kopyala") ve yeniden planlama orijinal görevi olduğu gibi taşıdığından geçerli bir createdBy
    // taşıyorsa ORİJİNAL ekleyen (rol + kişi) korunur. Panel formlarından gelen taze görevlerde
    // createdBy gelmez → ekleyen = bu oturum.
    if (payload && !VALID_CREATOR_ROLES.has(payload.createdBy)) {
      payload.createdBy = actorRole === STUDENT_ACTIVITY_ACTOR_ROLE ? 'ogrenci' : 'ebeveyn'
      payload.createdByUserId = actorId || null
    }

    if (!payload?.date || !payload?.title || !payload?.taskType) {
      return json(400, { error: 'Tarih, başlık ve görev türü zorunludur.' })
    }

    if (Boolean(payload.startTime) !== Boolean(payload.endTime)) {
      return json(400, { error: 'Başlangıç ve bitiş saati birlikte girilmeli.' })
    }

    await resolveTaskAttachmentRefs(payload, studentId)
    const attachmentError = applyTaskAttachmentsPayload(payload)
    if (attachmentError) {
      return json(400, { error: attachmentError })
    }
    await storeTaskAttachmentFiles(payload, studentId)

    // Özel ders görevinde öğretmen isteğe bağlıdır: seçili öğretmen varsa öğrenciye ait
    // ve aktif olduğu doğrulanır, ders adı öğretmen kaydından türetilir; öğretmen yoksa
    // görev yalnızca `subject` (ders adı) bilgisiyle kaydedilir.
    if (payload.studentTeacherId) {
      const teacherRecord = await resolveActiveParentPrivateTeacher(studentId, payload.studentTeacherId)
      if (!teacherRecord) {
        return json(400, { error: 'Geçersiz öğretmen seçimi.' })
      }
      payload.subject = teacherRecord.subject_name || null
    } else if (payload.taskType === PRIVATE_LESSON_TASK_TYPE && !payload.subject) {
      return json(400, { error: 'Özel ders için ders seçmelisiniz.' })
    }

    // Ödev-tipi görevde subject_id yoksa ders adından çöz (AddTaskDrawer subjectId göndermeyebilir):
    // öğretmen paneli ve Gelişim Analizi ders kapsamını bununla belirliyor.
    if (
      HOMEWORK_TASK_TYPE_SET.has(payload.taskType) &&
      !payload.subjectId &&
      payload.subject
    ) {
      const subjDb = await withRequest({ name: { type: sql.NVarChar(100), value: payload.subject } })
      const subjResult = await subjDb.query(`SELECT TOP 1 id FROM dbo.Subjects WHERE name = @name;`)
      if (subjResult.recordset[0]) payload.subjectId = subjResult.recordset[0].id
    }

    // Soru bankası testleri seçiliyse hedef soru sayısı istemciden değil kaynağın kendi
    // verisinden hesaplanır (bkz. sumTestQuestionCounts).
    if (Array.isArray(payload.selectedTestIds) && payload.selectedTestIds.length) {
      payload.targetQuestionCount = await sumTestQuestionCounts(payload.selectedTestIds)
    }

    const columns = ['student_id']
    const valuePlaceholders = ['@studentId']
    const bindings = {
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    }

    Object.entries(payload).forEach(([key, value]) => {
      if (key === 'studentId' || value === undefined || !FIELD_MAP[key]) return
      const { column, type, value: boundValue } = FIELD_MAP[key](value)
      columns.push(column)
      valuePlaceholders.push(`@${key}`)
      bindings[key] = { type, value: boundValue }
    })

    const requestDb = await withRequest(bindings)
    const result = await requestDb.query(`
      INSERT INTO dbo.Tasks (${columns.join(', ')})
      OUTPUT inserted.id
      VALUES (${valuePlaceholders.join(', ')});
    `)

    const insertedId = result.recordset[0].id
    const fetchDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: insertedId } })
    const fetchResult = await fetchDb.query(`${SELECT_TASK} WHERE t.id = @id;`)

    return json(201, { task: sanitizeTask(fetchResult.recordset[0]) })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    console.error('createTaskHandler failed', error)
    return json(500, { error: 'Görev oluşturulamadı.' })
  }
}

async function updateTaskHandler(request) {
  try {
    const taskId = request.params.taskId
    const payload = await request.json().catch(() => null)
    const { error, studentId, actorRole, actorId } = await requireStudentWriteContext(request, { studentId: payload?.studentId })
    if (error) {
      return error
    }

    // Görevi düzenlemek ekleyeni değiştirmez — istemci ne gönderirse göndersin yok say.
    if (payload) {
      delete payload.createdBy
      delete payload.createdByUserId
    }

    await resolveTaskAttachmentRefs(payload, studentId)
    const attachmentError = applyTaskAttachmentsPayload(payload)
    if (attachmentError) {
      return json(400, { error: attachmentError })
    }
    await storeTaskAttachmentFiles(payload, studentId)

    const previousDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const previousResult = await previousDb.query(`
      ${SELECT_TASK}
      WHERE t.id = @id AND t.student_id = @studentId;
    `)
    const previousRecord = previousResult.recordset[0]
    if (!previousRecord) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    // Öğrenci yalnızca kendi eklediği görevin tanımını düzenleyebilir; öğretmen/veli eklediği
    // görevlerde sadece kendi ilerlemesini güncelleyebilir. Veli (ebeveyn) tüm görevleri düzenler.
    if (actorRole === STUDENT_ACTIVITY_ACTOR_ROLE && previousRecord.created_by !== 'ogrenci') {
      const editsDefinition = Object.keys(payload || {}).some(
        (key) => PLAN_DEFINITION_FIELDS.has(key) && payload[key] !== undefined,
      )
      if (editsDefinition) {
        return json(403, {
          error: 'Bu görevi yalnızca ekleyen kişi düzenleyebilir.',
          code: 'NOT_TASK_CREATOR',
        })
      }
    }

    if (payload?.studentTeacherId) {
      const teacherRecord = await resolveActiveParentPrivateTeacher(studentId, payload.studentTeacherId)
      if (!teacherRecord) {
        return json(400, { error: 'Geçersiz öğretmen seçimi.' })
      }
      payload.subject = teacherRecord.subject_name || null
    }

    // Soru bankası testleri seçiliyse hedef soru sayısı istemciden değil kaynağın kendi
    // verisinden hesaplanır (bkz. sumTestQuestionCounts).
    if (Array.isArray(payload?.selectedTestIds) && payload.selectedTestIds.length) {
      payload.targetQuestionCount = await sumTestQuestionCounts(payload.selectedTestIds)
    }

    const setClauses = []
    const bindings = {
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    }

    Object.entries(payload || {}).forEach(([key, value]) => {
      if (key === 'studentId' || value === undefined || !FIELD_MAP[key]) return
      const { column, type, value: boundValue } = FIELD_MAP[key](value)
      setClauses.push(`${column} = @${key}`)
      bindings[key] = { type, value: boundValue }
    })

    if (setClauses.length === 0) {
      return json(400, { error: 'Güncellenecek alan bulunamadı.' })
    }

    const requestDb = await withRequest(bindings)
    const result = await requestDb.query(`
      UPDATE dbo.Tasks
      SET ${setClauses.join(', ')}
      WHERE id = @id AND student_id = @studentId;
    `)

    if (!result.rowsAffected[0]) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    const fetchDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: taskId } })
    const fetchResult = await fetchDb.query(`${SELECT_TASK} WHERE t.id = @id;`)
    await syncHomeworkCompletion(fetchResult.recordset[0])
    await recordStudentTaskUpdateActivities({
      previousRecord,
      nextRecord: fetchResult.recordset[0],
      payload,
      actorRole,
      actorId,
    })

    return json(200, { task: sanitizeTask(fetchResult.recordset[0]) })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    console.error('updateTaskHandler failed', error)
    return json(500, { error: 'Görev güncellenemedi.' })
  }
}

async function deleteTaskHandler(request) {
  try {
    const taskId = request.params.taskId
    const { error, studentId, actorRole } = await requireStudentWriteContext(request)
    if (error) {
      return error
    }

    // Öğrenci yalnızca kendi eklediği görevi silebilir (veli tüm görevleri silebilir).
    const existingDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const existing = await existingDb.query(`
      SELECT created_by FROM dbo.Tasks WHERE id = @id AND student_id = @studentId;
    `)
    if (!existing.recordset.length) {
      return json(404, { error: 'Görev bulunamadı.' })
    }
    if (actorRole === STUDENT_ACTIVITY_ACTOR_ROLE && existing.recordset[0].created_by !== 'ogrenci') {
      return json(403, {
        error: 'Bu görevi yalnızca ekleyen kişi silebilir.',
        code: 'NOT_TASK_CREATOR',
      })
    }

    const requestDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const result = await requestDb.query(`
      DELETE FROM dbo.Tasks
      OUTPUT deleted.id
      WHERE id = @id AND student_id = @studentId;
    `)

    if (!result.recordset.length) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    return json(200, { success: true })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    console.error('deleteTaskHandler failed', error)
    return json(500, { error: 'Görev silinemedi.' })
  }
}

// Soru bankası görevi için dijital optik cevap kağıdı: görevin bağlı olduğu testleri
// (isim, konu, soru sayısı) + o testler için öğrencinin daha önce kaydettiği cevapları/sonuçları döner.
// getTaskAnswerSheetHandler (öğrenci) ve panel-teacher'daki salt okunur öğretmen görünümü
// aynı sorgu mantığını paylaşır; auth/scope kontrolü çağıran handler'a ait olduğundan burada
// sadece taskId + studentId ile veri çekilir.
//
// Fotoğraflar burada tam photo_url olarak dönmez. Cevap kağıdında onlarca base64 görseli tek
// response'a gömmek modalı gereksiz yavaşlatıyordu; liste sadece ikon için id/hasPhoto taşır,
// gerçek görsel /wrong-questions/{id}/photo uçlarından tıklanınca tembel çekilir.
async function fetchTaskAnswerSheetData(taskId, studentId) {
  const taskDb = await withRequest({
    id: { type: sql.UniqueIdentifier, value: taskId },
    studentId: { type: sql.UniqueIdentifier, value: studentId },
  })
  const taskResult = await taskDb.query(`
    SELECT selected_test_ids_json, answers_json, test_results_json
    FROM dbo.Tasks WHERE id = @id AND student_id = @studentId;
  `)

  const taskRecord = taskResult.recordset[0]
  if (!taskRecord) {
    return null
  }

  const testIds = taskRecord.selected_test_ids_json ? JSON.parse(taskRecord.selected_test_ids_json) : []
  if (!testIds.length) {
    return { tests: [], photos: {} }
  }

  const answers = taskRecord.answers_json ? JSON.parse(taskRecord.answers_json) : {}
  const results = taskRecord.test_results_json ? JSON.parse(taskRecord.test_results_json) : {}

  const bindings = {}
  const placeholders = testIds.map((id, index) => {
    bindings[`test${index}`] = { type: sql.UniqueIdentifier, value: id }
    return `@test${index}`
  })
  const testsDb = await withRequest(bindings)
  const testsResult = await testsDb.query(`
    SELECT id, topic_name, name, question_count
    FROM dbo.ResourceBookTopicTests
    WHERE id IN (${placeholders.join(', ')});
  `)

  const testsById = new Map(testsResult.recordset.map((row) => [row.id, row]))
  const bookletTestIds = await fetchBookletTestIdSet(testIds)
  const tests = testIds
    .map((id) => testsById.get(id))
    .filter(Boolean)
    .map((row) => ({
      id: row.id,
      name: row.name,
      topicName: row.topic_name || undefined,
      questionCount: row.question_count,
      answers: answers[row.id] || {},
      result: results[row.id] || null,
      isMistakeBooklet: bookletTestIds.has(String(row.id).toLowerCase()),
    }))

  const photosDb = await withRequest({ taskId: { type: sql.UniqueIdentifier, value: taskId } })
  const [photosResult, analysesMap] = await Promise.all([
    photosDb.query(`
      SELECT id, test_id, question_number, topic, 1 AS has_photo FROM dbo.WrongQuestions
      WHERE task_id = @taskId AND photo_url IS NOT NULL;
    `),
    fetchWrongQuestionAnalyses(studentId),
  ])
  const photos = {}
  photosResult.recordset.forEach((row) => {
    if (!row.test_id) return
    const analysisComments = analysesMap.get(row.id) || []
    photos[row.test_id] = photos[row.test_id] || {}
    photos[row.test_id][row.question_number] = {
      id: row.id,
      hasPhoto: Boolean(row.has_photo),
      topic: row.topic || undefined,
      analysisComments,
    }
  })

  return { tests, photos }
}

async function getTaskAnswerSheetHandler(request) {
  try {
    const { error, studentId } = await requireStudentContext(request)
    if (error) {
      return error
    }

    const taskId = request.params.taskId
    const data = await fetchTaskAnswerSheetData(taskId, studentId)
    if (!data) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    return json(200, data)
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('getTaskAnswerSheetHandler failed', error)
    return json(500, { error: 'Cevap kağıdı yüklenemedi.' })
  }
}

// Cevap kağıdında yanlış işaretlenmiş bir soruya öğrencinin galeriden seçtiği ya da kamerayla
// çektiği fotoğrafı kaydeder. testId üzerinden yayın evi/kitap/konu/test adını server tarafında
// çözer (client'a güvenmiyoruz) ve dbo.WrongQuestions'a upsert eder; Hata Defterim bu tabloyu okur.
async function saveWrongQuestionPhotoHandler(request) {
  try {
    const taskId = request.params.taskId
    const testId = request.params.testId
    const orderNo = request.params.orderNo
    const payload = await request.json().catch(() => null)
    const { error, studentId } = await requireStudentWriteContext(request, { studentId: payload?.studentId })
    if (error) {
      return error
    }

    const photoCheck = sanitizeMistakePhoto(payload?.photo)
    if (photoCheck.error) {
      return json(400, { error: photoCheck.error })
    }

    const taskDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const taskResult = await taskDb.query(`
      SELECT subject, selected_test_ids_json, test_results_json, answers_json
      FROM dbo.Tasks WHERE id = @id AND student_id = @studentId;
    `)
    const taskRecord = taskResult.recordset[0]
    if (!taskRecord) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    const selectedTestIds = taskRecord.selected_test_ids_json ? JSON.parse(taskRecord.selected_test_ids_json) : []
    if (!selectedTestIds.includes(testId)) {
      return json(400, { error: 'Bu test bu göreve ait değil.' })
    }

    const results = taskRecord.test_results_json ? JSON.parse(taskRecord.test_results_json) : {}
    const answers = taskRecord.answers_json ? JSON.parse(taskRecord.answers_json) : {}
    const testResult = results[testId]
    const correctLabel = testResult?.correctLabels?.[orderNo]
    const studentAnswer = answers[testId]?.[orderNo]
    const isActuallyWrong = Boolean(testResult) && isMistakeAnswer(correctLabel, studentAnswer)
    if (!isActuallyWrong) {
      return json(400, { error: 'Bu soru yanlış işaretlenmemiş veya boş bırakılmamış.' })
    }

    const testInfoDb = await withRequest({ testId: { type: sql.UniqueIdentifier, value: testId } })
    const testInfoResult = await testInfoDb.query(`
      SELECT t.name AS test_name, tp.name AS topic_name, rb.name AS book_name, pub.name AS publisher_name
      FROM dbo.ResourceBookTopicTests t
      JOIN dbo.ResourceBookTopics tp ON tp.id = t.topic_id
      JOIN dbo.ResourceBooks rb ON rb.id = tp.resource_book_id
      JOIN dbo.Publishers pub ON pub.id = rb.publisher_id
      WHERE t.id = @testId;
    `)
    const testInfo = testInfoResult.recordset[0]
    if (!testInfo) {
      return json(404, { error: 'Test bulunamadı.' })
    }

    const bindings = {
      studentId: { type: sql.UniqueIdentifier, value: studentId },
      taskId: { type: sql.UniqueIdentifier, value: taskId },
      testId: { type: sql.UniqueIdentifier, value: testId },
      questionNumber: { type: sql.NVarChar(20), value: orderNo },
      subject: { type: sql.NVarChar(100), value: taskRecord.subject || 'Genel' },
      topic: { type: sql.NVarChar(200), value: testInfo.topic_name || null },
      testName: { type: sql.NVarChar(200), value: testInfo.test_name || null },
      bookName: { type: sql.NVarChar(200), value: testInfo.book_name || null },
      publisherName: { type: sql.NVarChar(200), value: testInfo.publisher_name || null },
      photoUrl: { type: sql.NVarChar(sql.MAX), value: await storeMistakePhoto(photoCheck.value, studentId) },
      errorType: { type: sql.NVarChar(50), value: 'cevap-kagidi' },
    }

    const updateDb = await withRequest(bindings)
    const updateResult = await updateDb.query(`
      UPDATE dbo.WrongQuestions
      SET topic = @topic, test_name = @testName, book_name = @bookName, publisher_name = @publisherName, photo_url = @photoUrl
      OUTPUT ${WRONG_QUESTION_OUTPUT_COLUMNS}
      WHERE student_id = @studentId AND task_id = @taskId AND test_id = @testId AND question_number = @questionNumber;
    `)

    let wrongQuestionRecord = updateResult.recordset[0]
    if (!wrongQuestionRecord) {
      const insertDb = await withRequest(bindings)
      const insertResult = await insertDb.query(`
        INSERT INTO dbo.WrongQuestions (student_id, task_id, test_id, subject, topic, test_name, book_name, publisher_name, question_number, error_type, photo_url)
        OUTPUT ${WRONG_QUESTION_OUTPUT_COLUMNS}
        VALUES (@studentId, @taskId, @testId, @subject, @topic, @testName, @bookName, @publisherName, @questionNumber, @errorType, @photoUrl);
      `)
      wrongQuestionRecord = insertResult.recordset[0]
    }

    return json(200, { wrongQuestion: sanitizeWrongQuestion(wrongQuestionRecord) })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('saveWrongQuestionPhotoHandler failed', error)
    return json(500, { error: 'Fotoğraf kaydedilemedi.' })
  }
}

// Popup'taki tek "Kaydet" butonu tüm testlerin o anki cevaplarını tek istekte gönderir.
// Her test için: sorular tam cevaplanmışsa dbo.TestAnswerKeys ile karşılaştırılıp doğru/yanlış/boş
// hesaplanır (cevap anahtarı eksikse test grade edilmeden atlanır); tamamlanmamış testler sadece
// ilerleme sayacına katkı sağlar. Görev seviyesinde toplamlar ve status buna göre güncellenir.
async function saveTaskAnswersHandler(request) {
  try {
    const taskId = request.params.taskId
    const payload = await request.json().catch(() => null)
    const { error, studentId, actorRole, actorId } = await requireStudentWriteContext(request, { studentId: payload?.studentId })
    if (error) {
      return error
    }

    const submittedTests = Array.isArray(payload?.tests) ? payload.tests : []
    if (!submittedTests.length) {
      return json(400, { error: 'Kaydedilecek cevap bulunamadı.' })
    }

    const taskDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const taskResult = await taskDb.query(`
      SELECT selected_test_ids_json, answers_json, test_results_json, status, completed_at
      FROM dbo.Tasks WHERE id = @id AND student_id = @studentId;
    `)
    const taskRecord = taskResult.recordset[0]
    if (!taskRecord) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    const selectedTestIds = taskRecord.selected_test_ids_json ? JSON.parse(taskRecord.selected_test_ids_json) : []
    if (!selectedTestIds.length) {
      return json(400, { error: 'Bu görev bir soru bankası testine bağlı değil.' })
    }

    const answers = taskRecord.answers_json ? JSON.parse(taskRecord.answers_json) : {}
    const results = taskRecord.test_results_json ? JSON.parse(taskRecord.test_results_json) : {}

    // Değerlendirilmiş test öğrenci akışında kilitlidir (kendi sonucunu değiştiremesin).
    // Veli, öğrencinin yanlış aktardığı bir optiği fark edip düzeltip yeniden notlatabilir.
    const canOverwriteGraded = actorRole !== STUDENT_ACTIVITY_ACTOR_ROLE

    submittedTests.forEach((entry) => {
      const testId = entry?.testId
      if (!testId || !selectedTestIds.includes(testId)) return
      if (results[testId] && !canOverwriteGraded) return

      answers[testId] = sanitizeAnswers(entry?.answers)
    })

    const testBindings = {}
    const testPlaceholders = selectedTestIds.map((id, index) => {
      testBindings[`test${index}`] = { type: sql.UniqueIdentifier, value: id }
      return `@test${index}`
    })
    const testsDb = await withRequest(testBindings)
    const testsResult = await testsDb.query(`
      SELECT id, question_count FROM dbo.ResourceBookTopicTests WHERE id IN (${testPlaceholders.join(', ')});
    `)
    const questionCountByTestId = new Map(testsResult.recordset.map((row) => [row.id, row.question_count]))

    let totalCompleted = 0
    let totalCorrect = 0
    let totalWrong = 0
    let totalBlank = 0
    let allGraded = true

    // Her test kendi cevap anahtarını bağımsız sorguladığından (bkz. gradeTestAnswers), bir
    // görevdeki testleri sırayla notlamak testler kadar ardışık DB round-trip'ine yol açıyordu.
    // Testler birbirinden bağımsız olduğu için hepsini paralel çalıştırıp toplamları sonra çıkarıyoruz.
    const gradedTests = await Promise.all(
      selectedTestIds.map(async (testId) => {
        const questionCount = questionCountByTestId.get(testId) || 0
        const testAnswers = answers[testId] || {}
        const answeredCount = Object.keys(testAnswers).length
        const { result } = await gradeTestAnswers(testId, questionCount, testAnswers)
        return { testId, questionCount, answeredCount, result }
      }),
    )

    gradedTests.forEach(({ testId, questionCount, answeredCount, result }) => {
      totalCompleted += Math.min(answeredCount, questionCount)

      if (result) {
        results[testId] = result
        totalCorrect += result.correct
        totalWrong += result.wrong
        totalBlank += result.blank
        return
      }

      delete results[testId]
      allGraded = false
    })

    const nextStatus = allGraded ? 'tamamlandi' : totalCompleted > 0 ? 'devam-ediyor' : 'bekliyor'

    const updateDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      answersJson: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(answers) },
      testResultsJson: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(results) },
      completedQuestionCount: { type: sql.Int, value: totalCompleted },
      correctCount: { type: sql.Int, value: totalCorrect },
      wrongCount: { type: sql.Int, value: totalWrong },
      blankCount: { type: sql.Int, value: totalBlank },
      status: { type: sql.NVarChar(30), value: nextStatus },
      // Sonradan düzeltme (veli) ilk tamamlanma zamanını korur; ilk kez tamamlanıyorsa şimdi.
      completedAt: { type: sql.DateTime2, value: allGraded ? (taskRecord.completed_at || new Date()) : null },
    })
    await updateDb.query(`
      UPDATE dbo.Tasks
      SET answers_json = @answersJson,
          test_results_json = @testResultsJson,
          completed_question_count = @completedQuestionCount,
          correct_count = @correctCount,
          wrong_count = @wrongCount,
          blank_count = @blankCount,
          status = @status,
          completed_at = @completedAt
      WHERE id = @id;
    `)

    // Yanlış işaretlenip fotoğrafı çekilen bir soru bu düzeltmede doğru cevaplandıysa,
    // ilgili kayıt (ve fotoğrafı) Hata Defteri'nden düşsün.
    await Promise.all(
      gradedTests
        .filter(({ result }) => result)
        .map(({ testId, result }) =>
          pruneCorrectedWrongQuestions(studentId, testId, answers[testId] || {}, result.correctLabels, { taskId }),
        ),
    )

    const fetchDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: taskId } })
    const fetchResult = await fetchDb.query(`${SELECT_TASK} WHERE t.id = @id;`)
    await syncHomeworkCompletion(fetchResult.recordset[0])
    const finalTask = sanitizeTask(fetchResult.recordset[0])

    if (actorRole === STUDENT_ACTIVITY_ACTOR_ROLE) {
      const completedNow = allGraded && !DONE_STATUSES.has(taskRecord.status) && !taskRecord.completed_at
      await recordTaskActivities({
        studentId: finalTask.studentId,
        taskId: finalTask.id,
        actorRole,
        actorUserId: actorId,
        entries: [
          {
            action: completedNow ? 'task_completed' : 'answers_saved',
            metadata: taskActivityMetadata(finalTask, null, {
              detail: buildProgressDetail(finalTask),
              completedQuestionCount: finalTask.completedQuestionCount,
            }),
          },
        ],
      })
    }

    return json(200, { task: finalTask })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    console.error('saveTaskAnswersHandler failed', error)
    return json(500, { error: 'Cevaplar kaydedilemedi.' })
  }
}

// "Basit kitap" (content_mode='simple') görevleri için tamamlama: kitapta hiç içerik/cevap
// anahtarı olmadığından soru-soru optik yapılamaz (bkz. saveTaskAnswersHandler) — öğrenci sadece
// toplam doğru/yanlış/boş sayısını girer, isteğe bağlı olarak yanlış sayısı kadar (fazlası değil)
// hata fotoğrafı ekleyebilir. Fotoğraflar soru kimliği taşımadığından mock-exam/serbest kayıt
// deseniyle aynı şekilde test_id=NULL, resource_book_id dolu satırlar olarak WrongQuestions'a düşer.
async function saveSimpleTaskResultHandler(request) {
  try {
    const taskId = request.params.taskId
    const payload = await request.json().catch(() => null)
    const { error, studentId, actorRole, actorId } = await requireStudentWriteContext(request, {
      studentId: payload?.studentId,
    })
    if (error) {
      return error
    }

    const taskDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const taskResult = await taskDb.query(`
      SELECT t.subject, t.resource_book_id, t.status, t.completed_at, rb.content_mode, rb.name AS book_name
      FROM dbo.Tasks t
      LEFT JOIN dbo.ResourceBooks rb ON rb.id = t.resource_book_id
      WHERE t.id = @id AND t.student_id = @studentId;
    `)
    const taskRecord = taskResult.recordset[0]
    if (!taskRecord) {
      return json(404, { error: 'Görev bulunamadı.' })
    }
    if (!taskRecord.resource_book_id || taskRecord.content_mode !== 'simple') {
      return json(400, { error: 'Bu görev basit kayıt modunda bir kitaba bağlı değil.' })
    }

    const parseCount = (value) => {
      const n = Number(value)
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
    }
    const correctCount = parseCount(payload?.correctCount)
    const wrongCount = parseCount(payload?.wrongCount)
    const blankCount = parseCount(payload?.blankCount)
    if (correctCount === null || wrongCount === null || blankCount === null) {
      return json(400, { error: 'Doğru, yanlış ve boş sayıları geçerli olmalı.' })
    }

    const requestedPhotos = Array.isArray(payload?.photos) ? payload.photos.slice(0, wrongCount) : []
    const photoValues = []
    for (const photo of requestedPhotos) {
      const photoCheck = sanitizeMistakePhoto(photo)
      if (photoCheck.error) return json(400, { error: photoCheck.error })
      if (photoCheck.value) photoValues.push(photoCheck.value)
    }

    const completedNow = !DONE_STATUSES.has(taskRecord.status)

    const updateDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      correctCount: { type: sql.Int, value: correctCount },
      wrongCount: { type: sql.Int, value: wrongCount },
      blankCount: { type: sql.Int, value: blankCount },
      completedQuestionCount: { type: sql.Int, value: correctCount + wrongCount + blankCount },
      completedAt: { type: sql.DateTime2, value: taskRecord.completed_at || new Date() },
    })
    await updateDb.query(`
      UPDATE dbo.Tasks
      SET correct_count = @correctCount, wrong_count = @wrongCount, blank_count = @blankCount,
          completed_question_count = @completedQuestionCount, status = 'tamamlandi', completed_at = @completedAt
      WHERE id = @id;
    `)

    for (const photoUrl of photoValues) {
      const photoDb = await withRequest({
        studentId: { type: sql.UniqueIdentifier, value: studentId },
        taskId: { type: sql.UniqueIdentifier, value: taskId },
        resourceBookId: { type: sql.UniqueIdentifier, value: taskRecord.resource_book_id },
        subject: { type: sql.NVarChar(100), value: taskRecord.subject || 'Genel' },
        bookName: { type: sql.NVarChar(200), value: taskRecord.book_name || null },
        errorType: { type: sql.NVarChar(50), value: 'soru-bankasi-basit' },
        photoUrl: { type: sql.NVarChar(sql.MAX), value: await storeMistakePhoto(photoUrl, studentId) },
      })
      await photoDb.query(`
        INSERT INTO dbo.WrongQuestions (student_id, task_id, resource_book_id, subject, book_name, error_type, photo_url)
        VALUES (@studentId, @taskId, @resourceBookId, @subject, @bookName, @errorType, @photoUrl);
      `)
    }

    const fetchDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: taskId } })
    const fetchResult = await fetchDb.query(`${SELECT_TASK} WHERE t.id = @id;`)
    const finalTask = sanitizeTask(fetchResult.recordset[0])

    if (actorRole === STUDENT_ACTIVITY_ACTOR_ROLE) {
      await recordTaskActivities({
        studentId: finalTask.studentId,
        taskId: finalTask.id,
        actorRole,
        actorUserId: actorId,
        entries: [
          {
            action: completedNow ? 'task_completed' : 'answers_saved',
            metadata: taskActivityMetadata(finalTask, null, {
              detail: `${correctCount}D ${wrongCount}Y ${blankCount}B`,
            }),
          },
        ],
      })
    }

    return json(200, { task: finalTask })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('saveSimpleTaskResultHandler failed', error)
    return json(500, { error: 'Sonuç kaydedilemedi.' })
  }
}

// Öğrenilmediği anlaşılan tek bir testi (cevapları ve sonucuyla) görevden çıkarır. Test kaynağı
// (dbo.ResourceBookTopicTests) silinmez, sadece bu görevin seçim/cevap/sonuç JSON'larından düşülür;
// böylece kütüphanede kalır ve öğrenciye daha sonra ayrı bir görev olarak yeniden atanabilir.
async function removeTaskTestHandler(request) {
  try {
    const taskId = request.params.taskId
    const testId = request.params.testId
    const payload = await request.json().catch(() => null)
    const { error, studentId, actorRole, actorId } = await requireStudentWriteContext(request, { studentId: payload?.studentId })
    if (error) {
      return error
    }

    const taskDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      studentId: { type: sql.UniqueIdentifier, value: studentId },
    })
    const taskResult = await taskDb.query(`
      SELECT selected_test_ids_json, answers_json, test_results_json, status, completed_at
      FROM dbo.Tasks WHERE id = @id AND student_id = @studentId;
    `)
    const taskRecord = taskResult.recordset[0]
    if (!taskRecord) {
      return json(404, { error: 'Görev bulunamadı.' })
    }

    const selectedTestIds = taskRecord.selected_test_ids_json ? JSON.parse(taskRecord.selected_test_ids_json) : []
    if (!selectedTestIds.includes(testId)) {
      return json(404, { error: 'Test bu göreve bağlı değil.' })
    }

    const answers = taskRecord.answers_json ? JSON.parse(taskRecord.answers_json) : {}
    const results = taskRecord.test_results_json ? JSON.parse(taskRecord.test_results_json) : {}
    const remainingTestIds = selectedTestIds.filter((id) => id !== testId)
    delete answers[testId]
    delete results[testId]

    let questionCountByTestId = new Map()
    if (remainingTestIds.length) {
      const testBindings = {}
      const testPlaceholders = remainingTestIds.map((id, index) => {
        testBindings[`test${index}`] = { type: sql.UniqueIdentifier, value: id }
        return `@test${index}`
      })
      const testsDb = await withRequest(testBindings)
      const testsResult = await testsDb.query(`
        SELECT id, question_count FROM dbo.ResourceBookTopicTests WHERE id IN (${testPlaceholders.join(', ')});
      `)
      questionCountByTestId = new Map(testsResult.recordset.map((row) => [row.id, row.question_count]))
    }

    let totalCompleted = 0
    let totalCorrect = 0
    let totalWrong = 0
    let totalBlank = 0
    let allGraded = remainingTestIds.length > 0

    remainingTestIds.forEach((id) => {
      const questionCount = questionCountByTestId.get(id) || 0
      const answeredCount = Object.keys(answers[id] || {}).length
      totalCompleted += Math.min(answeredCount, questionCount)

      const result = results[id]
      if (result) {
        totalCorrect += Number(result.correct) || 0
        totalWrong += Number(result.wrong) || 0
        totalBlank += Number(result.blank) || 0
      } else {
        allGraded = false
      }
    })

    const targetQuestionCount = remainingTestIds.reduce((sum, id) => sum + (questionCountByTestId.get(id) || 0), 0)
    const nextStatus = remainingTestIds.length === 0 ? 'bekliyor' : allGraded ? 'tamamlandi' : totalCompleted > 0 ? 'devam-ediyor' : 'bekliyor'

    const updateDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: taskId },
      selectedTestIdsJson: { type: sql.NVarChar(sql.MAX), value: remainingTestIds.length ? JSON.stringify(remainingTestIds) : null },
      answersJson: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(answers) },
      testResultsJson: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(results) },
      targetQuestionCount: { type: sql.Int, value: targetQuestionCount },
      completedQuestionCount: { type: sql.Int, value: totalCompleted },
      correctCount: { type: sql.Int, value: totalCorrect },
      wrongCount: { type: sql.Int, value: totalWrong },
      blankCount: { type: sql.Int, value: totalBlank },
      status: { type: sql.NVarChar(30), value: nextStatus },
      completedAt: { type: sql.DateTime2, value: nextStatus === 'tamamlandi' ? taskRecord.completed_at || new Date() : null },
    })
    await updateDb.query(`
      UPDATE dbo.Tasks
      SET selected_test_ids_json = @selectedTestIdsJson,
          answers_json = @answersJson,
          test_results_json = @testResultsJson,
          target_question_count = @targetQuestionCount,
          completed_question_count = @completedQuestionCount,
          correct_count = @correctCount,
          wrong_count = @wrongCount,
          blank_count = @blankCount,
          status = @status,
          completed_at = @completedAt
      WHERE id = @id;
    `)

    const fetchDb = await withRequest({ id: { type: sql.UniqueIdentifier, value: taskId } })
    const fetchResult = await fetchDb.query(`${SELECT_TASK} WHERE t.id = @id;`)
    await syncHomeworkCompletion(fetchResult.recordset[0])
    await syncHomeworkQuestionTotal(fetchResult.recordset[0])
    const finalTask = sanitizeTask(fetchResult.recordset[0])

    await recordTaskActivities({
      studentId: finalTask.studentId,
      taskId: finalTask.id,
      actorRole,
      actorUserId: actorId,
      entries: [
        {
          action: 'test_removed',
          metadata: taskActivityMetadata(finalTask, null, {
            detail: buildProgressDetail(finalTask),
          }),
        },
      ],
    })

    return json(200, { task: finalTask })
  } catch (error) {
    if (isConfigError(error)) {
      return json(503, { error: 'Kimlik doğrulama servisi yapılandırması eksik.' })
    }

    if (isSessionError(error)) {
      return json(401, { error: 'Oturum geçersiz.' })
    }

    console.error('removeTaskTestHandler failed', error)
    return json(500, { error: 'Test görevden kaldırılamadı.' })
  }
}

// Kitaplık / "Çocuklarım → Kaynaklar" ekranından bir testin sonucu girildiğinde ya da geri
// alındığında (dbo.StudentManualTestCompletions), o testi içeren "soru bankası ödevi"
// görevlerinin durumunu yeniden hesaplar. Bir görevin seçili testlerinin tümü — görevin kendi
// test_results_json'ı VEYA öğrencinin manuel tamamlamalarıyla — bittiyse görev otomatik
// 'tamamlandi' olur. Bir test geri alınıp görev artık eksik kalıyorsa ve görev yalnızca manuel
// tamamlamalarla bitmişse görev tekrar açılır. Görevin kendi optik akışıyla tamamlanmış
// (tüm testleri test_results_json'da grade edilmiş) görevlere dokunulmaz.
async function syncTasksForManualTestCompletion({ studentId, testId, actorRole, actorId }) {
  const norm = (value) => String(value || '').toLowerCase()
  const targetTestId = norm(testId)

  const listDb = await withRequest({
    studentId: { type: sql.UniqueIdentifier, value: studentId },
    needle: { type: sql.NVarChar(80), value: `%${testId}%` },
  })
  const tasksResult = await listDb.query(`
    SELECT id, title, subject, task_type, date, start_time, status, completed_at,
           selected_test_ids_json, test_results_json
    FROM dbo.Tasks
    WHERE student_id = @studentId AND is_draft = 0
      AND selected_test_ids_json IS NOT NULL
      AND selected_test_ids_json LIKE @needle;
  `)

  const affected = tasksResult.recordset
    .map((row) => {
      let selectedTestIds = []
      try {
        selectedTestIds = (JSON.parse(row.selected_test_ids_json) || []).map(norm)
      } catch {
        selectedTestIds = []
      }
      let results = {}
      try {
        const parsed = row.test_results_json ? JSON.parse(row.test_results_json) : {}
        results = Object.fromEntries(Object.entries(parsed || {}).map(([key, value]) => [norm(key), value]))
      } catch {
        results = {}
      }
      return { row, selectedTestIds, results }
    })
    .filter(({ selectedTestIds }) => selectedTestIds.includes(targetTestId))

  if (!affected.length) return

  const allTestIds = [...new Set(affected.flatMap(({ selectedTestIds }) => selectedTestIds))]
  const lookupBindings = { studentId: { type: sql.UniqueIdentifier, value: studentId } }
  const placeholders = allTestIds.map((id, index) => {
    lookupBindings[`t${index}`] = { type: sql.UniqueIdentifier, value: id }
    return `@t${index}`
  })

  const manualDb = await withRequest(lookupBindings)
  const manualResult = await manualDb.query(`
    SELECT test_id, correct_count, wrong_count, blank_count
    FROM dbo.StudentManualTestCompletions
    WHERE student_id = @studentId AND test_id IN (${placeholders.join(', ')});
  `)
  const manualByTestId = new Map(manualResult.recordset.map((row) => [norm(row.test_id), row]))

  const countsDb = await withRequest(lookupBindings)
  const countsResult = await countsDb.query(`
    SELECT id, question_count FROM dbo.ResourceBookTopicTests WHERE id IN (${placeholders.join(', ')});
  `)
  const questionCountByTestId = new Map(countsResult.recordset.map((row) => [norm(row.id), row.question_count || 0]))

  for (const { row, selectedTestIds, results } of affected) {
    const testDone = (tid) => Boolean(results[tid]) || manualByTestId.has(tid)
    const anyDone = selectedTestIds.some(testDone)
    const allDone = selectedTestIds.length > 0 && selectedTestIds.every(testDone)
    const gradedByTaskAlone = selectedTestIds.length > 0 && selectedTestIds.every((tid) => Boolean(results[tid]))

    let nextStatus = null
    if (allDone && row.status !== 'tamamlandi') {
      nextStatus = 'tamamlandi'
    } else if (!allDone && row.status === 'tamamlandi' && !gradedByTaskAlone) {
      nextStatus = anyDone ? 'devam-ediyor' : 'bekliyor'
    }
    if (!nextStatus) continue

    let totalCorrect = 0
    let totalWrong = 0
    let totalBlank = 0
    let totalCompleted = 0
    selectedTestIds.forEach((tid) => {
      const graded = results[tid]
      const manual = manualByTestId.get(tid)
      const source = graded || manual
      if (!source) return
      totalCompleted += questionCountByTestId.get(tid) || 0
      totalCorrect += Number(graded ? graded.correct : manual.correct_count) || 0
      totalWrong += Number(graded ? graded.wrong : manual.wrong_count) || 0
      totalBlank += Number(graded ? graded.blank : manual.blank_count) || 0
    })

    const completedAt = nextStatus === 'tamamlandi' ? row.completed_at || new Date() : null
    const updateDb = await withRequest({
      id: { type: sql.UniqueIdentifier, value: row.id },
      status: { type: sql.NVarChar(30), value: nextStatus },
      completedAt: { type: sql.DateTime2, value: completedAt },
      completedQuestionCount: { type: sql.Int, value: totalCompleted },
      correctCount: { type: sql.Int, value: totalCorrect },
      wrongCount: { type: sql.Int, value: totalWrong },
      blankCount: { type: sql.Int, value: totalBlank },
    })
    await updateDb.query(`
      UPDATE dbo.Tasks
      SET status = @status,
          completed_at = @completedAt,
          completed_question_count = @completedQuestionCount,
          correct_count = @correctCount,
          wrong_count = @wrongCount,
          blank_count = @blankCount
      WHERE id = @id;
    `)

    await recordTaskActivities({
      studentId,
      taskId: row.id,
      actorRole: actorRole || 'ebeveyn',
      actorUserId: actorId,
      entries: [
        {
          action: nextStatus === 'tamamlandi' ? 'task_completed' : 'task_reopened',
          metadata: {
            taskTitle: row.title || 'Görev',
            taskSummary: row.title || 'Görev',
            taskType: row.task_type,
            subject: row.subject || undefined,
            taskDate: toISODate(row.date),
            startTime: row.start_time || undefined,
            previousStatus: row.status,
            nextStatus,
            detail: `${totalCompleted} soru`,
            source: 'kitaplik',
            auto: true,
          },
        },
      ],
    })
  }
}

module.exports = {
  listTasksHandler,
  getTaskHandler,
  createTaskHandler,
  updateTaskHandler,
  deleteTaskHandler,
  getTaskAttachmentHandler,
  getTaskAnswerSheetHandler,
  saveTaskAnswersHandler,
  saveSimpleTaskResultHandler,
  saveWrongQuestionPhotoHandler,
  removeTaskTestHandler,
  fetchTaskAnswerSheetData,
  syncTasksForManualTestCompletion,
  SELECT_TASK,
  sanitizeTask,
  sanitizeTaskAttachment,
  sanitizeTaskAttachments,
  applyTaskAttachmentsPayload,
  resolveTaskAttachmentRefs,
  storeTaskAttachmentFiles,
}
