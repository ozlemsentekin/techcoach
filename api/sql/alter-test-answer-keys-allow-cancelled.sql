-- Cevap anahtarında iptal edilmiş soru desteği: correct_label = 'X' (iptal).
-- Notlamada iptal soru herkese doğru sayılır (bkz. api/src/testGrading.js CANCELLED_ANSWER_LABEL).
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_TestAnswerKeys_CorrectLabel')
    ALTER TABLE dbo.TestAnswerKeys DROP CONSTRAINT CK_TestAnswerKeys_CorrectLabel;
GO

ALTER TABLE dbo.TestAnswerKeys ADD CONSTRAINT CK_TestAnswerKeys_CorrectLabel
    CHECK (correct_label IN (N'A', N'B', N'C', N'D', N'E', N'X'));
GO
