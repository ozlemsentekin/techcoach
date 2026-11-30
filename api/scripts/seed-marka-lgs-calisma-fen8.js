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

// Marka Yayınları "LGS Çalışma Kitabı - Fen Bilimleri" (8. Sınıf).
// Her ünite = bir içerik. Kitapta ünite içi test ayrımı yok; ünitenin soruları (cevap anahtarındaki
// sürekli numaralandırma) 25'erli testlere bölünür, kalan soru son teste eklenir.
// Sayfa aralıkları ünite sayfalarına soru oranıyla dağıtılarak tahmin edildi.
// İdempotent: mevcut içerik/test atlanır, cevap anahtarı olan test yeniden yazılmaz.
const RESOURCE_BOOK_ID = '2071230E-2DAE-4FA5-B646-EDE4C7BD8ED9'
// X = iptal soru (herkese doğru sayılır; bkz. api/src/testGrading.js CANCELLED_ANSWER_LABEL)
const TEST_SIZE = 25

const UNITS = [
  {
    // 84 soru: 20'şerli 3 test + son test 24
    name: '1. Ünite: Mevsimler ve İklim',
    pages: [7, 52],
    testSize: 20,
    answers:
      'CAACDACDBC' + // 1-10
      'CABACCDBCD' + // 11-20
      'BABCAACBCC' + // 21-30
      'DBADDAADCD' + // 31-40
      'ACCBAABBBA' + // 41-50
      'BABDCCDABD' + // 51-60
      'DDBDACBABD' + // 61-70
      'DBCBCBDCAB' + // 71-80
      'DBDB', //        81-84
  },
  {
    // 112 soru: 20'şerli 4 test + son test 32 (kalan son teste eklenir)
    name: '2. Ünite: DNA ve Genetik Kod',
    pages: [53, 120],
    testSize: 20,
    answers:
      'CCABBADDCD' + // 1-10
      'BDCCABDABD' + // 11-20
      'CCBDACBACB' + // 21-30
      'DBACACDDBC' + // 31-40
      'CCCBCDBBBB' + // 41-50
      'ACDBBCADAA' + // 51-60
      'CCDDBCBBAA' + // 61-70
      'CABCCDCBDC' + // 71-80
      'CABDDBAABB' + // 81-90
      'ACCDCCCBDD' + // 91-100
      'ACAABAAABC' + // 101-110
      'BC', //          111-112
  },
  {
    // 94 soru: 20'şerli 4 test + kalan 14 soru ayrı 5. test
    name: '3. Ünite: Basınç',
    pages: [121, 184],
    testSize: 20,
    remainder: 'separate',
    answers:
      'CACBBBADCB' + // 1-10
      'ADCDBBADDC' + // 11-20
      'BBADABCACD' + // 21-30
      'BDBAACDCAD' + // 31-40
      'CABADCAAAD' + // 41-50
      'ADABCBBCAD' + // 51-60
      'BDBABDBADB' + // 61-70
      'CDCDBCABDA' + // 71-80
      'ADDCDCDCBB' + // 81-90
      'CADC', //        91-94
  },
  {
    // 103 soru: 20'şerli 4 test + son test 23
    name: '4. Ünite: Madde ve Endüstri',
    pages: [185, 244],
    testSize: 20,
    answers:
      'CCCDCBBABC' + // 1-10
      'CBCCADDADA' + // 11-20
      'BCDDCBACAA' + // 21-30
      'BBBABACDBC' + // 31-40
      'DCABABDDCC' + // 41-50
      'CCAACADABC' + // 51-60
      'ADBCBCADCA' + // 61-70
      'CBCAABDABC' + // 71-80
      'BADBACCCAB' + // 81-90
      'CCCABDBBDC' + // 91-100
      'BDB', //         101-103
  },
  {
    // 46 soru: 23'erli 2 test
    name: '5. Ünite: Basit Makineler',
    pages: [245, 274],
    testSize: 23,
    answers:
      'BADADBCBBD' + // 1-10
      'ADDBACDDBB' + // 11-20
      'CBDDABCCDA' + // 21-30
      'BDCBADBBAB' + // 31-40
      'DAACAA', //      41-46
  },
  {
    // 33 soru: 16 + 17
    name: '6. Ünite: Enerji Dönüşümleri ve Çevre Bilimi',
    pages: [275, 296],
    testSize: 16,
    answers:
      'ADCDCDDADC' + // 1-10
      'CDACBCDDAD' + // 11-20
      'CBADADBCDD' + // 21-30
      'DDD', //         31-33
  },
  {
    // 13 soru: tek test
    name: '7. Ünite: Elektrik Yükleri ve Elektrik Enerjisi',
    pages: [297, 305],
    testSize: 13,
    answers: 'ABCDBACBCC' + 'CBA', // 1-13
  },
  // Merkezi Sınav Soruları: her yıl ayrı içerik, tek test
  {
    name: '2018-2019 Merkezi Sınav Soruları',
    pages: [309, 319],
    testSize: 20,
    answers: 'CDACCBDACA' + 'DABCDCDABB', // 1-20
  },
  {
    name: '2019-2020 Merkezi Sınav Soruları',
    pages: [321, 333],
    testSize: 20,
    answers: 'DCACCDDBCA' + 'BADCCBBDAB', // 1-20
  },
  {
    name: '2020-2021 Merkezi Sınav Soruları',
    pages: [335, 343],
    testSize: 20,
    answers: 'DABCBACDBB' + 'ADCADBACCD', // 1-20
  },
  {
    name: '2021-2022 Merkezi Sınav Soruları',
    pages: [345, 355],
    testSize: 20,
    answers: 'DBCACBCDAC' + 'DABBACBDAD', // 1-20
  },
  {
    name: '2022-2023 Merkezi Sınav Soruları',
    pages: [357, 368],
    testSize: 20,
    answers: 'ADBCBCADAB' + 'BCDBACADCD', // 1-20
  },
  {
    // 13. soru MEB tarafından iptal edildi → X
    name: '2023-2024 Merkezi Sınav Soruları',
    pages: [371, 384],
    testSize: 20,
    answers: 'BDDABCDACD' + 'BAXACDBABC', // 1-20
  },
  {
    name: '2024-2025 Merkezi Sınav Soruları',
    pages: [387, 401],
    testSize: 20,
    answers: 'ACDCBDADBC' + 'CBADACBCAD', // 1-20
  },
  {
    // 2 test: 10 örnek soru (cevap anahtarı s. 411) + 20 soruluk LGS (cevap anahtarı s. 422)
    name: '2025-2026 Merkezi Sınav Soruları',
    parts: [
      { name: 'Örnek Sorular', pages: [403, 411], answers: 'CDBABCBDAA' },
      { name: 'LGS Soruları', pages: [412, 422], answers: 'CADBACBDBC' + 'BADCADBCAB' },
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
