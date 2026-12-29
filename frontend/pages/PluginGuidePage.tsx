import guide from '../../docs/plugins.md?raw'
import { msg } from '../i18n/messages.ts'
import { usePageTitle } from '../lib/usePageTitle.ts'
import { Link } from 'react-router'
import { MarkdownText } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

/** docs/plugins.md, shown in the app. It is written in English only, like the plugin API. */
export default function PluginGuidePage() {
  usePageTitle(msg('Plugin guide'))
  return (
    <AppFrame topbarLeft={<span className="fl-topbar__title"><Link to="/plugins">{msg('Plugins')}</Link> / {msg('Plugin guide')}</span>}>
      <div className="fl-page" data-plugins-page="true">
        <article className="fl-page__inner fl-page__inner--narrow fl-plugin-guide" lang="en">
          <MarkdownText content={guide} />
        </article>
      </div>
    </AppFrame>
  )
}
