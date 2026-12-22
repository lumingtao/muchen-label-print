import { Alert, Button, Space } from 'antd'
import type { IosLabelPdf } from './ios-label-print'

export type LabelPdfOptions = { files: IosLabelPdf[]; reason: 'more' | 'fallback' | 'blocked' }

export function IosLabelPdfActions({ options, onOpen, onSave, onClose }: { options?: LabelPdfOptions;
  onOpen: (file: IosLabelPdf) => void; onSave: (file: IosLabelPdf) => void; onClose: () => void }) {
  if (!options) return null
  const {files,reason} = options
  return <Alert className="ll-notice" type={reason === 'blocked' ? 'warning' : 'info'} showIcon
    title={reason === 'more' ? '还有其他纸型的标签' : reason === 'blocked' ? '浏览器没有打开新标签页' : 'PDF 已在新标签页打开'}
    description={<>
      <p>在浏览器打开 PDF 后，从浏览器分享菜单选「微打」。也可保存 PDF，再到微打首页点「打印 PDF」。</p>
      {files.map(pdf => <Space wrap className="ll-pdf-file" key={pdf.file.name}>
        <strong>{pdf.paper.width} × {pdf.paper.height} mm · {pdf.pages} 张</strong>
        <Button size="small" onClick={() => onOpen(pdf)}>打开 PDF</Button>
        <Button size="small" onClick={() => onSave(pdf)}>保存 PDF</Button>
      </Space>)}
    </>}
    closable onClose={onClose} />
}
