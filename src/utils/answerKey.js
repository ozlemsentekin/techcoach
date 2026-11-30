// Cevap anahtarında iptal edilmiş soru (ör. MEB'in iptal ettiği LGS sorusu). Backend'de
// api/src/testGrading.js CANCELLED_ANSWER_LABEL ile aynı; notlamada herkese doğru sayılır.
export const CANCELLED_ANSWER_LABEL = 'X'

export function isCancelledAnswerLabel(label) {
  return label === CANCELLED_ANSWER_LABEL
}

// Cevap anahtarı hücresinde gösterilecek metin.
export function formatAnswerKeyLabel(label) {
  return isCancelledAnswerLabel(label) ? 'İptal' : label
}
