import { useState } from 'react'
import { Database, Monitor, Moon, Save, Sun } from 'lucide-react'
import type { Settings, Theme } from '../../shared/contracts'
import { Button } from './ui/button'

export function SettingsView({ settings, onSave }: {
  settings: Settings; onSave: (values: Pick<Settings, 'theme' | 'concurrency'>) => void
}) {
  const [theme, setTheme] = useState(settings.theme)
  const [concurrency, setConcurrency] = useState(String(settings.concurrency))
  const themes = [
    { key: 'system', label: 'Sistema', icon: Monitor },
    { key: 'light', label: 'Claro', icon: Sun },
    { key: 'dark', label: 'Escuro', icon: Moon },
  ] as const
  return <form className="settings-grid" onSubmit={event => {
    event.preventDefault()
    onSave({ theme, concurrency: Number(concurrency) })
  }}>
    <section className="panel setting-section">
      <h2>Aparência</h2><p>Escolha o tema da interface.</p>
      <fieldset className="theme-options">
        <legend className="sr-only">Tema</legend>
        {themes.map(({ key, label, icon: Icon }) => <label className={key === theme ? 'theme-option selected' : 'theme-option'} key={key}>
          <input className="sr-only" type="radio" value={key} name="theme" checked={theme === key} onChange={event => setTheme(event.target.value as Theme)} />
          <Icon size={20} />{label}
        </label>)}
      </fieldset>
    </section>
    <section className="panel setting-section">
      <h2>Indexação</h2><p>Defina quantos arquivos podem ser lidos em paralelo nas próximas varreduras.</p>
      <label className="setting-field">Processamentos simultâneos <input type="number" min={1} max={16} step={1} required value={concurrency} onChange={event => setConcurrency(event.target.value)} /></label>
      <p>Em discos rígidos mecânicos, poucas leituras simultâneas podem ser mais rápidas.</p>
    </section>
    <section className="panel setting-section">
      <h2>Banco de dados</h2><p>Localização do catálogo SQLite neste computador.</p>
      <div className="database-path"><Database size={18} /><code>{settings.databasePath}</code></div>
    </section>
    <div className="actions"><Button type="submit" disabled={theme === settings.theme && Number(concurrency) === settings.concurrency}><Save size={17} /> Salvar configurações</Button></div>
  </form>
}
