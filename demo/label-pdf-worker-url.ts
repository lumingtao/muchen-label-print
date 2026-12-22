import pdfWorker from './label-pdf-native-worker.js?url&no-inline'

// Vite's content-hashed asset is shipped by the existing assets/* publisher.
export const nativeLabelPdfWorker = new URL(pdfWorker, location.href).href
