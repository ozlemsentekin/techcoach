-- Öğrencinin göreve başladığı saat (HH:MM). Görev kartından isteğe bağlı girilen bir nottur;
-- ara verilmiş olabileceği için görev süresi (timer_elapsed_seconds) bundan hesaplanmaz.
-- Eklemeli ve NULL'a izin veren kolon: eski satırlar/kod etkilenmez. Kod deploy'undan ÖNCE çalıştırılmalı
-- (SELECT_TASK bu kolonu okur).
IF COL_LENGTH('dbo.Tasks', 'actual_start_time') IS NULL
BEGIN
  ALTER TABLE dbo.Tasks ADD actual_start_time CHAR(5) NULL;
END;
GO
