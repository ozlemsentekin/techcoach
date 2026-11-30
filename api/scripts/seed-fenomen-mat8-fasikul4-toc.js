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

// Fenomen Yayınları "4. Fasikül - Olasılık ve Cebirsel İfadeler" (8. Sınıf Matematik).
// Yalnızca İçindekiler (içerik + test + sayfa) oluşturur; soru sayısı ve cevap anahtarı
// cevap anahtarı görselinden sonra ayrı script ile doldurulacak (question_count = NULL).
// Son testlerin bitiş sayfası, bir sonraki başlığın başladığı sayfaya göre tahmin edildi.
// "LGS'de Çıkmış Sorular" bölümleri, Fasikül 3'teki gibi ünitenin son içeriğine test olarak eklendi.
const RESOURCE_BOOK_ID = '2C20F069-56FD-4E87-9FA4-202A2E26E763'

const SECTIONS = [
  {
    name: 'Olası Durumları Belirleme',
    tests: [
      { no: 1, pages: [7, 8] },
      { no: 2, pages: [9, 10] },
      { no: 3, pages: [11, 12] },
      { no: 4, pages: [13, 14] },
      { no: 5, pages: [15, 20] },
      { no: 6, pages: [21, 22] },
      { no: 7, pages: [23, 25] },
      { name: "Olasılık İle İlgili LGS'de Çıkmış Sorular", pages: [26, 31] },
    ],
  },
  {
    name: 'Basit Cebirsel İfadeler',
    tests: [
      { no: 1, pages: [36, 37] },
      { no: 2, pages: [38, 39] },
    ],
  },
  {
    name: 'Özdeşlik',
    tests: [
      { no: 1, pages: [42, 43] },
      { no: 2, pages: [44, 45] },
    ],
  },
  {
    name: 'İki Kare Farkı Özdeşliği',
    tests: [
      { no: 1, pages: [48, 49] },
      { no: 2, pages: [50, 51] },
    ],
  },
  {
    name: 'Cebirsel İfadeyi Çarpanlarına Ayırma',
    tests: [
      { no: 1, pages: [54, 55] },
      { no: 2, pages: [56, 57] },
      { no: 3, pages: [58, 61] },
      { no: 4, pages: [62, 65] },
      { no: 5, pages: [66, 69] },
      { no: 6, pages: [70, 73] },
      { name: "Cebirsel İfadeler ve Özdeşlikler İle İlgili LGS'de Çıkmış Sorular", pages: [74, 79] },
    ],
  },
]

async function main() {
  loadLocalSettings()
  const connectionString = process.env.SQL_CONNECTION_STRING
  if (!connectionString) throw new Error('SQL_CONNECTION_STRING is missing.')

  const pool = await sql.connect(connectionString)
  try {
    const book = await pool
      .request()
      .input('id', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
      .query('SELECT id, name, resource_type FROM dbo.ResourceBooks WHERE id = @id;')
    if (!book.recordset.length) throw new Error(`ResourceBook not found: ${RESOURCE_BOOK_ID}`)
    console.log(`ResourceBook: ${book.recordset[0].name} (${book.recordset[0].resource_type})`)

    let topicsCreated = 0
    let testsCreated = 0
    let skipped = 0

    for (const section of SECTIONS) {
      let topicId
      const existingTopic = await pool
        .request()
        .input('rbId', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
        .input('name', sql.NVarChar(200), section.name)
        .query('SELECT id FROM dbo.ResourceBookTopics WHERE resource_book_id = @rbId AND name = @name;')

      if (existingTopic.recordset.length) {
        topicId = existingTopic.recordset[0].id
        console.log(`İçerik (mevcut): ${section.name}`)
      } else {
        const inserted = await pool
          .request()
          .input('rbId', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
          .input('name', sql.NVarChar(200), section.name).query(`
            INSERT INTO dbo.ResourceBookTopics (resource_book_id, name)
            OUTPUT inserted.id
            VALUES (@rbId, @name);
          `)
        topicId = inserted.recordset[0].id
        topicsCreated += 1
        console.log(`İçerik (yeni): ${section.name}`)
      }

      for (const test of section.tests) {
        const testName = test.name || `Test ${test.no}`
        const existingTest = await pool
          .request()
          .input('topicId', sql.UniqueIdentifier, topicId)
          .input('name', sql.NVarChar(200), testName)
          .query('SELECT id FROM dbo.ResourceBookTopicTests WHERE topic_id = @topicId AND name = @name;')
        if (existingTest.recordset.length) {
          console.log(`  ${testName} zaten var, atlanıyor.`)
          skipped += 1
          continue
        }

        const [pageStart, pageEnd] = test.pages
        await pool
          .request()
          .input('topicId', sql.UniqueIdentifier, topicId)
          .input('topicName', sql.NVarChar(200), section.name)
          .input('name', sql.NVarChar(200), testName)
          .input('pageStart', sql.Int, pageStart)
          .input('pageEnd', sql.Int, pageEnd)
          .input('pageCount', sql.Int, pageEnd - pageStart + 1).query(`
            INSERT INTO dbo.ResourceBookTopicTests (topic_id, topic_name, name, page_start, page_end, page_count, question_count)
            VALUES (@topicId, @topicName, @name, @pageStart, @pageEnd, @pageCount, NULL);
          `)
        testsCreated += 1
        console.log(`  ${testName} (s. ${pageStart}-${pageEnd}) eklendi.`)
      }
    }

    console.log(`\nBitti. İçerik: +${topicsCreated}, test: +${testsCreated} (atlanan ${skipped})`)
  } finally {
    await pool.close()
  }
}

main().catch((error) => {
  console.error('Seed failed')
  console.error(error)
  process.exit(1)
})
