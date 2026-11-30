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

// Marka Yayınları "LGS Çalışma Kitabı - Matematik" (8. Sınıf).
// Her ünite = bir içerik. Kitapta ünite içi test ayrımı yok; ünitenin soruları (cevap anahtarındaki
// sürekli numaralandırma) 25'erli testlere bölünür, kalan soru son teste eklenir.
// Sayfa aralıkları ünite sayfalarına soru oranıyla dağıtılarak tahmin edildi.
// İdempotent: mevcut içerik/test atlanır, cevap anahtarı olan test yeniden yazılmaz.
const RESOURCE_BOOK_ID = '897818DB-8653-437B-83E7-8C3F9180D242'
const TEST_SIZE = 25

const UNITS = [
  {
    name: '1. Ünite: Çarpanlar ve Katlar - Üslü İfadeler',
    pages: [7, 84],
    answers:
      'CDBBBBCCBC' + // 1-10
      'ACAAABCCAB' + // 11-20
      'DDBBCCBCCB' + // 21-30
      'BCBCBCDCAD' + // 31-40
      'DDABBCCABA' + // 41-50
      'CBBBBBDBCD' + // 51-60
      'BAACCABCBC' + // 61-70
      'BDBACBACCB' + // 71-80
      'DCBBCCAADA' + // 81-90
      'DACBDCBBBB' + // 91-100
      'DBCBDDBCCA' + // 101-110
      'CABCDABBCC' + // 111-120
      'CCDCBACBDD' + // 121-130
      'CCABDACDCB' + // 131-140
      'ABACACABCB' + // 141-150
      'BC', //          151-152
  },
  {
    // 116 soru: 20'şerli 5 test + kalan 16 soru ayrı 6. test
    name: '2. Ünite: Kareköklü İfadeler - Veri Analizi',
    pages: [85, 150],
    testSize: 20,
    remainder: 'separate',
    answers:
      'BCBBCBBBBC' + // 1-10
      'BDDAADBDBD' + // 11-20
      'ACCCBACBCC' + // 21-30
      'CCDDABAACB' + // 31-40
      'DCABDCBBBB' + // 41-50
      'CBCBCBCCBC' + // 51-60
      'DBABDACBCA' + // 61-70
      'BADBDCDCCA' + // 71-80
      'DBBBCCADDB' + // 81-90
      'CCAACBCBCA' + // 91-100
      'CCCCABDBDB' + // 101-110
      'CBBDAB', //      111-116
  },
  {
    // 112 soru: 28'erli 4 test
    name: '3. Ünite: Basit Olayların Olma Olasılığı - Cebirsel İfadeler ve Özdeşlikler',
    pages: [151, 214],
    testSize: 28,
    answers:
      'CBDCDCBABD' + // 1-10
      'BABDBCBCDB' + // 11-20
      'ACBBCDCDDB' + // 21-30
      'ACCDDCDBCD' + // 31-40
      'ADDAACBBBA' + // 41-50
      'BBDBBADCCA' + // 51-60
      'ABCCBADCCA' + // 61-70
      'BCBACBADCC' + // 71-80
      'AACBAADDAC' + // 81-90
      'BBDCBCBCBA' + // 91-100
      'CDDCAACBAD' + // 101-110
      'CD', //          111-112
  },
  {
    // 69 soru: 17'şerli 3 test + son test 18
    name: '4. Ünite: Doğrusal Denklemler - Eşitsizlikler',
    pages: [215, 256],
    testSize: 17,
    answers:
      'ABCBCCADCB' + // 1-10
      'CBCADDCCAB' + // 11-20
      'BDBCCCBCBC' + // 21-30
      'ACBBDCCBBD' + // 31-40
      'BCDBABBDBC' + // 41-50
      'CCCAAABDCD' + // 51-60
      'BCDCCBAAC', //   61-69
  },
  {
    // 32 soru: 16'şarlı 2 test
    name: '5. Ünite: Üçgenler - Eşlik ve Benzerlik',
    pages: [257, 280],
    testSize: 16,
    answers:
      'CDABCBDBDD' + // 1-10
      'CBDDCBDBDB' + // 11-20
      'BDBBDADBDC' + // 21-30
      'BD', //          31-32
  },
  {
    // Cevap anahtarında 13 soru var → tek test
    name: '6. Ünite: Dönüşüm Geometrisi - Geometrik Cisimler',
    pages: [281, 290],
    testSize: 16,
    answers: 'BACCABACDCCAC', // 1-13
  },
  // Merkezi Sınav Soruları: her yıl ayrı içerik, tek test
  {
    name: '2018-2019 Merkezi Sınav Soruları',
    pages: [293, 305],
    testSize: 20,
    answers: 'BCCDACBDAD' + 'BCCBACBABD', // 1-20
  },
  {
    name: '2019-2020 Merkezi Sınav Soruları',
    pages: [307, 319],
    testSize: 20,
    answers: 'DACDABCACB' + 'CBDBDBCBAD', // 1-20
  },
  {
    name: '2020-2021 Merkezi Sınav Soruları',
    pages: [321, 335],
    testSize: 20,
    answers: 'BBDCABADDC' + 'CABCADBBAC', // 1-20
  },
  {
    name: '2021-2022 Merkezi Sınav Soruları',
    pages: [337, 351],
    testSize: 20,
    answers: 'DABDCCABDA' + 'CBDCBCDACB', // 1-20
  },
  {
    name: '2022-2023 Merkezi Sınav Soruları',
    pages: [353, 363],
    testSize: 20,
    answers: 'CABDBCBABC' + 'BDCADBADCA', // 1-20
  },
  {
    name: '2023-2024 Merkezi Sınav Soruları',
    pages: [365, 375],
    testSize: 20,
    answers: 'DBABBDAABB' + 'CDADCCDCBC', // 1-20
  },
  {
    name: '2024-2025 Merkezi Sınav Soruları',
    pages: [377, 391],
    testSize: 20,
    answers: 'DCCBADABDD' + 'BCCBBDACBA', // 1-20
  },
  {
    // 2 test: önce 10 örnek soru (cevap anahtarı s. 398), ardından ikinci test
    name: '2025-2026 Merkezi Sınav Soruları',
    parts: [
      { name: 'Örnek Sorular', pages: [393, 398], answers: 'CDABDBCDAC' },
      { name: 'LGS Soruları', pages: [399, 407], answers: 'BBDCBCADDA' + 'BDACACDBBC' }, // cevap anahtarı s. 407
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
    for (const t of splitTests(unit)) if (!/^[A-D]+$/.test(t.answers)) throw new Error(`Geçersiz cevap: ${unit.name} / ${t.name}`)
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
