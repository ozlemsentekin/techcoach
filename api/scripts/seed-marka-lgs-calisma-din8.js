const fs = require('fs')
const path = require('path')
const sql = require('mssql')

const localSettingsPath = path.join(__dirname, '..', 'local.settings.json')
function loadLocalSettings() {
  if (!fs.existsSync(localSettingsPath)) return
  const parsed = JSON.parse(fs.readFileSync(localSettingsPath, 'utf8'))
  Object.entries(parsed.Values || {}).forEach(([key, value]) => {
    if (!process.env[key] && typeof value === 'string') process.env[key] = value
  })
}

// Marka Yayınları "LGS Çalışma Kitabı - Din Kültürü ve Ahlak Bilgisi" (8. Sınıf; Sözel kitabın Din bölümü).
// Her ünite = bir içerik. Kitapta ünite içi test ayrımı yok; ünitenin soruları (cevap anahtarındaki
// sürekli numaralandırma) 25'erli testlere bölünür, kalan soru son teste eklenir.
// Sayfa aralıkları ünite sayfalarına soru oranıyla dağıtılarak tahmin edildi.
// İdempotent: mevcut içerik/test atlanır, cevap anahtarı olan test yeniden yazılmaz.
const RESOURCE_BOOK_ID = '58CFC204-172B-46A3-9712-A0B5D6255761'
// X = iptal soru (herkese doğru sayılır; bkz. api/src/testGrading.js CANCELLED_ANSWER_LABEL)
const TEST_SIZE = 25

const UNITS = [
  {
    // 73 soru: 25'erli 2 test + kalan 23 soru ayrı 3. test
    name: '1. Ünite: Kader İnancı',
    pages: [101, 124],
    testSize: 25,
    remainder: 'separate',
    answers:
      'DDACABBCBD' + // 1-10
      'ACBBBADCAD' + // 11-20
      'ABDADAABBB' + // 21-30
      'CDADACBBAD' + // 31-40
      'CBDACCBBDD' + // 41-50
      'BDCACABDCD' + // 51-60
      'BBDDABDCAC' + // 61-70
      'CDA', //         71-73
  },
  {
    // 66 soru: 22'şerli 3 test
    name: '2. Ünite: Zekât ve Sadaka',
    pages: [125, 148],
    testSize: 22,
    answers:
      'BBDBBBDCBB' + // 1-10
      'AADCACBACB' + // 11-20
      'CCADBDCBBB' + // 21-30
      'CCBDDDCADD' + // 31-40
      'BCABACBBCD' + // 41-50
      'ABAADCBBAA' + // 51-60
      'ACAACC', //      61-66
  },
  {
    // 59 soru: 20 + 20 + 19
    name: '3. Ünite: Din ve Hayat',
    pages: [149, 168],
    testSize: 20,
    remainder: 'separate',
    answers:
      'DBCACDCBCC' + // 1-10
      'DBDBDCCBCD' + // 11-20
      'ADCBDAACCA' + // 21-30
      'CCDBDCCACD' + // 31-40
      'BACBADDCAC' + // 41-50
      'DDBBDDCAD', //   51-59
  },
  {
    // 25 soru: tek test
    name: "4. Ünite: Hz. Muhammed'in Örnekliği",
    pages: [169, 176],
    testSize: 25,
    answers: 'CAACADCCDA' + 'DBBDBCDACB' + 'CBBCC', // 1-25
  },
  {
    // 17 soru: tek test
    name: "5. Ünite: Kur'an-ı Kerim ve Özellikleri",
    pages: [177, 182],
    testSize: 17,
    answers: 'BBDBAACDBC' + 'BDBADBB', // 1-17
  },
  // Merkezi Sınav Soruları (Sözel Bölüm): her yıl ayrı içerik, tek test; yalnızca Din soruları.
  // Sayfa aralığı Sözel bölümün tamamı (Din sorularının sayfası ayrıca bilinmiyor).
  {
    name: '2018-2019 Merkezi Sınav Soruları',
    pages: [345, 355],
    testSize: 10,
    answers: 'DBACBADCAC', // 1-10
  },
  {
    name: '2019-2020 Merkezi Sınav Soruları',
    pages: [357, 367],
    testSize: 10,
    answers: 'BDABCDACBD', // 1-10
  },
  {
    name: '2020-2021 Merkezi Sınav Soruları',
    pages: [369, 381],
    testSize: 10,
    answers: 'BCBADCADBA', // 1-10
  },
  {
    name: '2021-2022 Merkezi Sınav Soruları',
    pages: [383, 397],
    testSize: 10,
    answers: 'ACBADCBDAC', // 1-10
  },
  {
    name: '2022-2023 Merkezi Sınav Soruları',
    pages: [399, 412],
    testSize: 10,
    answers: 'BCDCADBADC', // 1-10
  },
  {
    name: '2023-2024 Merkezi Sınav Soruları',
    pages: [415, 427],
    testSize: 10,
    answers: 'CDABCCBDBA', // 1-10
  },
  {
    name: '2024-2025 Merkezi Sınav Soruları',
    pages: [429, 442],
    testSize: 10,
    answers: 'CDBBADBCAA', // 1-10
  },
  {
    // 2 test: 5 örnek soru + 10 soruluk LGS (yalnız Din). Sayfalar TAHMİNİ (bölüm 444'te başlıyor; bitişler bilinmiyor).
    name: '2025-2026 Merkezi Sınav Soruları',
    parts: [
      { name: 'Örnek Sorular', pages: [444, 449], answers: 'DABCD' },
      { name: 'LGS Soruları', pages: [450, 463], answers: 'DCAACBDCAB' },
    ],
  },
]

// remainder 'merge' (varsayılan): kalan sorular son teste eklenir; 'separate': kalan ayrı test olur.
function splitTests(unit) {
  // Elle tanımlı testler (adı/sayfası kitapta belli olanlar)
  if (unit.parts) {
    return unit.parts.map((p) => ({
      name: p.name,
      legacyName: p.name,
      answers: p.answers,
      firstQ: 1,
      lastQ: p.answers.length,
      pageStart: p.pages[0],
      pageEnd: p.pages[1],
    }))
  }
  const size = unit.testSize || TEST_SIZE
  const total = unit.answers.length
  const count =
    unit.remainder === 'separate' ? Math.ceil(total / size) : Math.max(1, Math.floor(total / size))
  const [pStart, pEnd] = unit.pages
  const totalPages = pEnd - pStart + 1
  const tests = []
  for (let i = 0; i < count; i += 1) {
    const qStart = i * size
    const qEnd = i === count - 1 ? total : qStart + size
    const pageStart = pStart + Math.round((qStart / total) * totalPages)
    const pageEnd = i === count - 1 ? pEnd : pStart + Math.round((qEnd / total) * totalPages) - 1
    // Ad, kitaptaki sürekli soru aralığını taşır (optik form test içinde 1'den numaralar).
    tests.push({
      name: `Test ${i + 1} (${qStart + 1}-${qEnd})`,
      legacyName: `Test ${i + 1}`,
      answers: unit.answers.slice(qStart, qEnd),
      firstQ: qStart + 1,
      lastQ: qEnd,
      pageStart,
      pageEnd,
    })
  }
  return tests
}

async function main() {
  loadLocalSettings()
  const dryRun = process.argv.includes('--dry-run')

  for (const unit of UNITS) {
    for (const t of splitTests(unit)) if (!/^[A-DX]+$/.test(t.answers)) throw new Error(`Geçersiz cevap: ${unit.name} / ${t.name}`)
  }

  if (dryRun) {
    for (const unit of UNITS) {
      console.log(`${unit.name} (${splitTests(unit).reduce((n, t) => n + t.answers.length, 0)} soru)`)
      for (const t of splitTests(unit)) {
        console.log(`  ${t.name}: soru ${t.firstQ}-${t.lastQ} (${t.answers.length}), s. ${t.pageStart}-${t.pageEnd}, ${t.answers}`)
      }
    }
    return
  }

  const connectionString = process.env.SQL_CONNECTION_STRING
  if (!connectionString) throw new Error('SQL_CONNECTION_STRING is missing.')
  const pool = await sql.connect(connectionString)
  try {
    const book = await pool
      .request()
      .input('id', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
      .query('SELECT id, name FROM dbo.ResourceBooks WHERE id = @id;')
    if (!book.recordset.length) throw new Error(`ResourceBook not found: ${RESOURCE_BOOK_ID}`)
    console.log(`ResourceBook: ${book.recordset[0].name}`)

    for (const unit of UNITS) {
      const existing = await pool
        .request()
        .input('rbId', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
        .input('name', sql.NVarChar(200), unit.name)
        .query('SELECT id FROM dbo.ResourceBookTopics WHERE resource_book_id = @rbId AND name = @name;')
      let topicId
      if (existing.recordset.length) {
        topicId = existing.recordset[0].id
        console.log(`İçerik (mevcut): ${unit.name}`)
      } else {
        const ins = await pool
          .request()
          .input('rbId', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
          .input('name', sql.NVarChar(200), unit.name)
          .query('INSERT INTO dbo.ResourceBookTopics (resource_book_id, name) OUTPUT inserted.id VALUES (@rbId, @name);')
        topicId = ins.recordset[0].id
        console.log(`İçerik (yeni): ${unit.name}`)
      }

      for (const t of splitTests(unit)) {
        // Eski ad ("Test N") ile yazılmış testi yeni ada ("Test N (a-b)") taşı.
        const renamed = await pool
          .request()
          .input('topicId', sql.UniqueIdentifier, topicId)
          .input('oldName', sql.NVarChar(200), t.legacyName)
          .input('newName', sql.NVarChar(200), t.name)
          .query(`UPDATE dbo.ResourceBookTopicTests SET name = @newName
                  WHERE topic_id = @topicId AND name = @oldName
                    AND NOT EXISTS (SELECT 1 FROM dbo.ResourceBookTopicTests x WHERE x.topic_id = @topicId AND x.name = @newName);`)
        if (renamed.rowsAffected[0]) console.log(`  ${t.legacyName} → ${t.name} olarak yeniden adlandırıldı.`)

        const found = await pool
          .request()
          .input('topicId', sql.UniqueIdentifier, topicId)
          .input('name', sql.NVarChar(200), t.name)
          .query(`SELECT t.id, (SELECT COUNT(*) FROM dbo.TestAnswerKeys k WHERE k.test_id = t.id) AS key_count
                  FROM dbo.ResourceBookTopicTests t WHERE t.topic_id = @topicId AND t.name = @name;`)
        if (found.recordset.length && found.recordset[0].key_count > 0) {
          console.log(`  ${t.name}: zaten var (cevap anahtarı dolu), atlanıyor.`)
          continue
        }

        const tx = new sql.Transaction(pool)
        await tx.begin()
        try {
          let testId
          if (found.recordset.length) {
            testId = found.recordset[0].id
            await new sql.Request(tx)
              .input('id', sql.UniqueIdentifier, testId)
              .input('qc', sql.Int, t.answers.length)
              .query('UPDATE dbo.ResourceBookTopicTests SET question_count = @qc WHERE id = @id;')
          } else {
            const ins = await new sql.Request(tx)
              .input('topicId', sql.UniqueIdentifier, topicId)
              .input('topicName', sql.NVarChar(200), unit.name)
              .input('name', sql.NVarChar(200), t.name)
              .input('ps', sql.Int, t.pageStart)
              .input('pe', sql.Int, t.pageEnd)
              .input('pc', sql.Int, t.pageEnd - t.pageStart + 1)
              .input('qc', sql.Int, t.answers.length).query(`
                INSERT INTO dbo.ResourceBookTopicTests (topic_id, topic_name, name, page_start, page_end, page_count, question_count)
                OUTPUT inserted.id
                VALUES (@topicId, @topicName, @name, @ps, @pe, @pc, @qc);
              `)
            testId = ins.recordset[0].id
          }
          const req = new sql.Request(tx).input('testId', sql.UniqueIdentifier, testId)
          const values = t.answers.split('').map((label, idx) => {
            req.input(`o${idx}`, sql.Int, idx + 1)
            req.input(`l${idx}`, sql.NChar(1), label)
            return `(@testId, @o${idx}, @l${idx})`
          })
          await req.query(`INSERT INTO dbo.TestAnswerKeys (test_id, order_no, correct_label) VALUES ${values.join(', ')};`)
          await tx.commit()
          console.log(`  ${t.name}: soru ${t.firstQ}-${t.lastQ} (${t.answers.length}), s. ${t.pageStart}-${t.pageEnd} yazıldı.`)
        } catch (err) {
          await tx.rollback()
          throw err
        }
      }
    }
  } finally {
    await pool.close()
  }
}

main().catch((error) => {
  console.error('Seed failed')
  console.error(error)
  process.exit(1)
})
