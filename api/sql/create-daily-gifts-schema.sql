-- Günlük Hediye Kutusu: öğrenci o günün tüm görevlerini tamamlayınca ekranda sallanan bir hediye
-- kutusu çıkar; kutu açılınca velinin önceden tanımladığı hediye gösterilir.
--
-- dbo.StudentGifts           : velinin çocuğu için tanımladığı hediye havuzu.
--   gift_date NULL           → havuz hediyesi (rastgele seçilir); dolu → yalnızca o gün verilir (önceliklidir).
--   is_repeatable = 0        → bir kez verilince is_active = 0 olur (tek seferlik hediye).
-- dbo.StudentDailyGiftClaims : öğrenci+gün başına tek kayıt — o gün hangi hediyenin verildiği ve kutunun
--   ne zaman açıldığı. opened_at dolu + parent_seen_at boş → velinin zilinde "hediye açıldı" bildirimi;
--   delivered_at → veli gerçek hediyeyi verdi. Hediye sonradan silinse/düzenlense de geçmiş bozulmasın diye içerik kopyalanır.
--
-- Eklemeli migration: eski kod etkilenmez. Kod deploy'undan ÖNCE çalıştırılmalı.

IF OBJECT_ID('dbo.StudentGifts', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.StudentGifts (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_StudentGifts PRIMARY KEY DEFAULT NEWID(),
    student_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_StudentGifts_Student REFERENCES dbo.Users(id),
    title NVARCHAR(120) NOT NULL,
    description NVARCHAR(500) NULL,
    emoji NVARCHAR(16) NULL,
    image_url NVARCHAR(1000) NULL,
    gift_date DATE NULL,
    is_repeatable BIT NOT NULL CONSTRAINT DF_StudentGifts_IsRepeatable DEFAULT 1,
    is_active BIT NOT NULL CONSTRAINT DF_StudentGifts_IsActive DEFAULT 1,
    created_by_user_id UNIQUEIDENTIFIER NULL,
    created_at DATETIME2 NOT NULL CONSTRAINT DF_StudentGifts_CreatedAt DEFAULT SYSUTCDATETIME(),
    updated_at DATETIME2 NOT NULL CONSTRAINT DF_StudentGifts_UpdatedAt DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_StudentGifts_Student ON dbo.StudentGifts (student_id, is_active, gift_date);
END;
GO

IF OBJECT_ID('dbo.StudentDailyGiftClaims', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.StudentDailyGiftClaims (
    id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_StudentDailyGiftClaims PRIMARY KEY DEFAULT NEWID(),
    student_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_StudentDailyGiftClaims_Student REFERENCES dbo.Users(id),
    claim_date DATE NOT NULL,
    gift_id UNIQUEIDENTIFIER NULL
      CONSTRAINT FK_StudentDailyGiftClaims_Gift REFERENCES dbo.StudentGifts(id) ON DELETE SET NULL,
    source NVARCHAR(20) NOT NULL,           -- 'scheduled' | 'pool' | 'default'
    title NVARCHAR(120) NOT NULL,
    description NVARCHAR(500) NULL,
    emoji NVARCHAR(16) NULL,
    image_url NVARCHAR(1000) NULL,
    opened_at DATETIME2 NULL,
    parent_seen_at DATETIME2 NULL,          -- velinin zildeki "hediye açıldı" bildirimini okuduğu an
    delivered_at DATETIME2 NULL,            -- velinin gerçek hediyeyi "Verildi" işaretlediği an
    created_at DATETIME2 NOT NULL CONSTRAINT DF_StudentDailyGiftClaims_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_StudentDailyGiftClaims_StudentDate UNIQUE (student_id, claim_date)
  );
END;
GO

-- Tablo bu kolonlar eklenmeden önce oluşturulduysa (idempotent).
IF COL_LENGTH('dbo.StudentDailyGiftClaims', 'parent_seen_at') IS NULL
BEGIN
  ALTER TABLE dbo.StudentDailyGiftClaims ADD parent_seen_at DATETIME2 NULL;
END;
GO

IF COL_LENGTH('dbo.StudentDailyGiftClaims', 'delivered_at') IS NULL
BEGIN
  ALTER TABLE dbo.StudentDailyGiftClaims ADD delivered_at DATETIME2 NULL;
END;
GO
