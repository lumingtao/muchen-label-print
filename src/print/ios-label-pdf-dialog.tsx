import { useRef, useState } from 'react'
import { Alert, App, Button, Modal, Space } from 'antd'
import { canShareLabelPdf, downloadLabelPdf, type IosLabelPdf } from './ios-label-print'

export function IosLabelPdfDialog({ files, onClose }: { files: IosLabelPdf[]; onClose: () => void }) {
  const { message } = App.useApp()
  const sharing = useRef(false)
  const [active, setActive] = useState<string>()
  const [failure, setFailure] = useState<string>()

  async function share(file: File) {
    if (sharing.current) return
    if (!canShareLabelPdf(file)) { setFailure(file.name); return }
    sharing.current = true
    setActive(file.name)
    setFailure(undefined)
    try {
      // Invoke in this button event. The PDF is already prepared; there is no async step before share().
      await navigator.share({ files: [file] })
      message.info('已交给系统分享菜单，未登记打印。')
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) setFailure(file.name)
    } finally {
      sharing.current = false
      setActive(undefined)
    }
  }

  const close = () => { if (!sharing.current) { setFailure(undefined); onClose() } }
  return <Modal title="微打 PDF" rootClassName="ll-overlay" open={files.length > 0} footer={null}
    width={460} destroyOnHidden onCancel={close} mask={{ closable: false }}
    keyboard={!active} closable={!active}>
    <p className="ll-output-note">在分享菜单选「微打」。再到微打首页选「打印 PDF」，找到该文件，点「下一步」，核对纸型后打印。</p>
    <p className="ll-output-note">找不到微打或分享失败，可下载 PDF，存到「文件」后在微打导入。分享或保存都不会登记打印。</p>
    {files.map(({file,paper,pages}) => {
      const supported = canShareLabelPdf(file)
      return <section key={file.name} className="ll-pdf-file" aria-label={paper.width + ' × ' + paper.height + ' mm PDF'}>
        <div className="ll-summary"><strong>{paper.width} × {paper.height} mm · {pages} 张</strong></div>
        <code className="ll-pdf-filename">{file.name}</code>
        {!supported && <p className="ll-output-note">此浏览器不能直接分享 PDF，请下载后导入。</p>}
        {failure === file.name && <Alert type="warning" showIcon title="未能分享此 PDF。可重试或下载同一份文件。" />}
        <Space wrap>
          {supported && <Button type="primary" loading={active === file.name} disabled={!!active}
            onClick={() => void share(file)}>分享至微打</Button>}
          <Button disabled={!!active} onClick={() => {
            try { downloadLabelPdf(file) }
            catch { message.error('无法下载此 PDF，请重试。') }
          }}>下载 PDF</Button>
        </Space>
      </section>
    })}
  </Modal>
}
