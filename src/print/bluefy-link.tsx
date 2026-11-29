import { Button, Space } from 'antd'

export function BluefyLink({ disabled, targetUrl = window.location.href }: { disabled?: boolean; targetUrl?: string }) {
  const link = new URL('bluefy://open')
  link.searchParams.set('url', targetUrl)
  return <Space wrap>
    <Button href={link.href} disabled={disabled}>用 Bluefy 打印</Button>
    <a href="https://apps.apple.com/cn/app/id1492822055" target="_blank" rel="noreferrer">下载 Bluefy</a>
  </Space>
}
