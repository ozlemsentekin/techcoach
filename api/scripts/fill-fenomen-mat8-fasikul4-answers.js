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

// Fenomen "4. Fasikül - Olasılık ve Cebirsel İfadeler" — mevcut testlere (seed-fenomen-mat8-fasikul4-toc.js)
// question_count + TestAnswerKeys yazar. Cevap anahtarı görselindeki numaralı açık uçlu
// etkinlik cevapları (1-24) modelde tutulmuyor, atlanır. Cevap anahtarı zaten olan test atlanır.
const RESOURCE_BOOK_ID = '2C20F069-56FD-4E87-9FA4-202A2E26E763'

const ANSWERS = {
  'Olası Durumları Belirleme': {
    'Test 1': 'BCCDBBBCADCD',
    'Test 2': 'DDCCABCCCBDB',
    'Test 3': 'CDCDCCDCDADB',
    'Test 4': 'CCCBCBBDAC',
    'Test 5': 'DCBBBBDBCCBD',
    'Test 6': 'ABDD',
    'Test 7': 'BABCCC',
    "Olasılık İle İlgili LGS'de Çıkmış Sorular": 'CBCBCBCCABBA',
  },
  'Basit Cebirsel İfadeler': {
    'Test 1': 'DABACDAABBD',
    'Test 2': 'BACBDCAB',
  },
  'Özdeşlik': {
    'Test 1': 'CABDDCACCDC',
    'Test 2': 'ADBACDBD',
  },
  'İki Kare Farkı Özdeşliği': {
    'Test 1': 'CDBCCADDBB',
    'Test 2': 'DCDCCABCB',
  },
  'Cebirsel İfadeyi Çarpanlarına Ayırma': {
    'Test 1': 'CDCBDCCADCBA',
    'Test 2': 'CBDBDAAB',
    'Test 3': 'DABBCBDD',
    'Test 4': 'CADBBACC',
    'Test 5': 'DACCCDAA',
    'Test 6': 'CCBADAA',
    "Cebirsel İfadeler ve Özdeşlikler İle İlgili LGS'de Çıkmış Sorular": 'BBAADADABDACBADADD',
  },
}

async function main() {
  loadLocalSettings()
  const connectionString = process.env.SQL_CONNECTION_STRING
  if (!connectionString) throw new Error('SQL_CONNECTION_STRING is missing.')

  for (const [topic, tests] of Object.entries(ANSWERS)) {
    for (const [name, answers] of Object.entries(tests)) {
      if (!/^[A-D]+$/.test(answers)) throw new Error(`Invalid answers for ${topic} / ${name}: ${answers}`)
    }
  }

  const pool = await sql.connect(connectionString)
  try {
    let updated = 0
    let skipped = 0
    let answerRows = 0

    for (const [topicName, tests] of Object.entries(ANSWERS)) {
      for (const [testName, answers] of Object.entries(tests)) {
        const found = await pool
          .request()
          .input('rbId', sql.UniqueIdentifier, RESOURCE_BOOK_ID)
          .input('topicName', sql.NVarChar(200), topicName)
          .input('name', sql.NVarChar(200), testName).query(`
            SELECT t.id,
                   (SELECT COUNT(*) FROM dbo.TestAnswerKeys k WHERE k.test_id = t.id) AS key_count
            FROM dbo.ResourceBookTopicTests t
            JOIN dbo.ResourceBookTopics tp ON tp.id = t.topic_id
            WHERE tp.resource_book_id = @rbId AND tp.name = @topicName AND t.name = @name;
          `)
        if (found.recordset.length !== 1) {
          throw new Error(`Test bulunamadı/tekil değil: ${topicName} / ${testName} (${found.recordset.length})`)
        }
        const { id: testId, key_count: keyCount } = found.recordset[0]
        if (keyCount > 0) {
          console.log(`${topicName} / ${testName}: cevap anahtarı zaten var (${keyCount}), atlanıyor.`)
          skipped += 1
          continue
        }

        const tx = new sql.Transaction(pool)
        await tx.begin()
        try {
          await new sql.Request(tx)
            .input('id', sql.UniqueIdentifier, testId)
            .input('qc', sql.Int, answers.length)
            .query('UPDATE dbo.ResourceBookTopicTests SET question_count = @qc WHERE id = @id;')

          const req = new sql.Request(tx).input('testId', sql.UniqueIdentifier, testId)
          const values = answers.split('').map((label, idx) => {
            req.input(`o${idx}`, sql.Int, idx + 1)
            req.input(`l${idx}`, sql.NChar(1), label)
            return `(@testId, @o${idx}, @l${idx})`
          })
          await req.query(`INSERT INTO dbo.TestAnswerKeys (test_id, order_no, correct_label) VALUES ${values.join(', ')};`)
          await tx.commit()
        } catch (err) {
          await tx.rollback()
          throw err
        }
        updated += 1
        answerRows += answers.length
        console.log(`${topicName} / ${testName}: ${answers.length} soru + cevap anahtarı yazıldı.`)
      }
    }

    console.log(`\nBitti. Test: ${updated} güncellendi (atlanan ${skipped}), cevap anahtarı satırı: +${answerRows}`)
  } finally {
    await pool.close()
  }
}

main().catch((error) => {
  console.error('Fill failed')
  console.error(error)
  process.exit(1)
})
