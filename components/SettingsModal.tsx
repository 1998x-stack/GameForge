'use client';

import { useEffect, useRef, useState } from 'react';
import { X, Eye, EyeOff, Save, Settings as Gear } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import { modelAllowedForProvider, providerDefaults, providerForBaseUrl, providerLabel } from '@/lib/provider';
import { useLanguage } from './Language';
import styles from './SettingsModal.module.css';

export interface AppSettings {
  provider: string;
  apiKey: string;
  model: string;
  baseUrl: string;
  githubToken: string;
}

const key = 'ai-game-settings';
const credentialsKey = 'gameforge-tab-credentials';
const deepseekDefaults = CONFIG.providers.deepseek;
const empty: AppSettings = {
  provider: providerLabel('deepseek'), apiKey: '', githubToken: '',
  model: deepseekDefaults.defaultModel, baseUrl: deepseekDefaults.defaultBaseUrl,
};
const modelName = /^[a-zA-Z0-9._\/-]{1,100}$/;
function validBase(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search &&
      CONFIG.providers.allowedBaseHosts.some(host => host === url.host);
  } catch { return false; }
}

export function loadSettings(): AppSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '{}');
    const baseUrl = typeof stored?.baseUrl === 'string' && validBase(stored.baseUrl) ? stored.baseUrl : empty.baseUrl;
    const providerKey = providerForBaseUrl(baseUrl);
    const provider = providerLabel(providerKey);
    // Never reuse another provider's credentials when upgrading a saved configuration.
    if (stored?.provider && stored.provider !== provider) return empty;
    const defaults = providerDefaults(provider);
    const auth = JSON.parse(sessionStorage.getItem(credentialsKey) || 'null') ?? stored;
    return {
      provider,
      apiKey: typeof auth?.apiKey === 'string' ? auth.apiKey : '',
      githubToken: typeof auth?.githubToken === 'string' ? auth.githubToken : '',
      model: typeof stored?.model === 'string' && modelAllowedForProvider(providerKey, stored.model) ? stored.model : defaults.defaultModel,
      baseUrl,
    };
  } catch { return empty; }
}

interface Props {
  open: boolean;
  initial: AppSettings;
  onClose: () => void;
  onSave: (settings: AppSettings) => void;
}

export default function SettingsModal({ open, initial, onClose, onSave }: Props) {
  const t = useLanguage();
  const [settings, setSettings] = useState(initial);
  const [showKey, setShowKey] = useState(false);
  const [showGhToken, setShowGhToken] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open || !dialog.current) return;
    const element = dialog.current;
    setSettings(initial);
    setShowKey(false);
    setShowGhToken(false);
    setError('');
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '{}');
      setRemember(!sessionStorage.getItem(credentialsKey) && !!(stored?.apiKey || stored?.githubToken));
    } catch { setRemember(false); }
    element.showModal();
    return () => element.close();
  }, [open, initial]);

  function save() {
    const baseUrl = settings.baseUrl.trim() || empty.baseUrl;
    if (!validBase(baseUrl)) {
      return setError(t('Use an HTTPS address on an allowed provider host (' + CONFIG.providers.allowedBaseHosts.join(', ') + ') without credentials or query parameters.',
        '请填写受支持的模型服务地址（' + CONFIG.providers.allowedBaseHosts.join('、') + '），使用 HTTPS，不要包含凭据或查询参数。'));
    }
    const provider = providerForBaseUrl(baseUrl);
    const defaults = providerDefaults(provider);
    const storedModel = settings.model.trim();
    // A model id only works on the provider it belongs to; follow the endpoint
    // when the field still holds the other provider's default.
    const otherDefault = provider === 'iagent'
      ? CONFIG.providers.deepseek.defaultModel : CONFIG.providers.iagent.defaultModel;
    const next = { ...settings, provider: providerLabel(provider), apiKey: settings.apiKey.trim(),
      githubToken: settings.githubToken.trim(), baseUrl,
      model: !storedModel || storedModel === otherDefault ? defaults.defaultModel : storedModel };
    if (!modelName.test(next.model)) {
      return setError(t('Check the model name. Use letters, digits, periods, dashes, slashes or underscores.',
        '请检查模型名称，只能使用字母、数字、点、短横线、斜线和下划线。'));
    }
    if (provider === 'iagent' && !next.model.includes('/')) {
      return setError(t('iAgent model IDs use the instance/model format, for example iagent/standard.',
        'iAgent 模型名称需使用 实例/模型 格式，例如 iagent/standard。'));
    }
    if (provider !== 'iagent' && next.model.includes('/')) {
      return setError(t('DeepSeek model IDs do not contain a slash. Use the iAgent endpoint for iagent/* models.',
        'DeepSeek 模型名称不含斜线；iagent/* 模型请使用 iAgent 接口地址。'));
    }
    try {
      const { apiKey, githubToken, ...preferences } = next;
      if (remember || (!apiKey && !githubToken)) sessionStorage.removeItem(credentialsKey);
      else sessionStorage.setItem(credentialsKey, JSON.stringify({ apiKey, githubToken }));
      localStorage.setItem(key, JSON.stringify(remember ? next : preferences));
    } catch {
      return setError(t('Could not save. Check browser storage permissions.', '保存失败，请检查浏览器的存储权限。'));
    }
    onSave(next);
    onClose();
  }
  function update(field: keyof AppSettings, value: string) {
    setSettings(previous => ({ ...previous, [field]: value }));
    setError('');
  }
  if (!open) return null;

  const defaults = providerDefaults(providerForBaseUrl(settings.baseUrl.trim() || empty.baseUrl));
  return <dialog ref={dialog} aria-labelledby="settings-modal-title" className={styles.dialog}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }} onCancel={onClose}>
    <form onSubmit={event => { event.preventDefault(); save(); }}>
      <header>
        <Gear size={20} color="#ff8da3" />
        <h2 id="settings-modal-title">{t('Settings', '设置')}</h2>
        <button type="button" onClick={onClose} aria-label={t('Close settings', '关闭设置')}><X size={18}/></button>
      </header>
      <div className={styles.body}>
        <div>
          <h3>{providerLabel(providerForBaseUrl(settings.baseUrl.trim() || empty.baseUrl))}</h3>
          <p>{t('Optional for AI editing. Local play, coding and verification work without a key.',
            '仅在使用 AI 修改游戏时需要。试玩、编写代码和本地验证均无需密钥。')}</p>
        </div>
        <div>
          <label htmlFor="api-key">{t('API key', 'API 密钥')}</label>
          <div className={styles.secret}>
            <input id="api-key" autoComplete="off" spellCheck={false} maxLength={512}
              type={showKey ? 'text' : 'password'} value={settings.apiKey}
              onChange={e => update('apiKey', e.target.value)} placeholder="sk-… or igw_…"/>
            <button type="button" onClick={() => setShowKey(v => !v)}
              aria-label={showKey ? t('Hide API key', '隐藏 API 密钥') : t('Show API key', '显示 API 密钥')}>
              {showKey ? <EyeOff size={17}/> : <Eye size={17}/>}
            </button>
          </div>
        </div>
        <label>{t('Model', '模型')}
          <input value={settings.model} maxLength={100} spellCheck={false} placeholder={defaults.defaultModel}
            onChange={e => update('model', e.target.value)}/>
        </label>
        <label>{t('Base URL', '接口地址')}
          <input value={settings.baseUrl} maxLength={256} spellCheck={false} placeholder={defaults.defaultBaseUrl}
            onChange={e => update('baseUrl', e.target.value)}/>
        </label>
        <div>
          <label htmlFor="github-token">{t('GitHub token', 'GitHub 令牌')} · {t('Optional', '可选')}</label>
          <div className={styles.secret}>
            <input id="github-token" autoComplete="off" spellCheck={false} maxLength={512}
              type={showGhToken ? 'text' : 'password'} value={settings.githubToken}
              onChange={e => update('githubToken', e.target.value)} placeholder="ghp_…"/>
            <button type="button" onClick={() => setShowGhToken(v => !v)}
              aria-label={showGhToken ? t('Hide GitHub token', '隐藏 GitHub 令牌') : t('Show GitHub token', '显示 GitHub 令牌')}>
              {showGhToken ? <EyeOff size={17}/> : <Eye size={17}/>}
            </button>
          </div>
          <p>{t('Used for publishing. Leave blank for local projects.', '用于对外发布，本地项目留空即可。')}</p>
        </div>
        <div>
          <label className={styles.remember}>
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>
            {t('Remember credentials on this device', '在此设备上记住凭据')}
          </label>
          <p>{remember ? t('Stored in plain text in this browser. Use only on a private device.',
            '凭据以明文保存在浏览器中，仅建议在私人设备上开启。')
            : t('Keys are kept in this browser tab until it closes.', '密钥仅保存在当前浏览器标签页，关闭后清除。')}</p>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={onClose}>{t('Cancel', '取消')}</button>
        <button type="submit"><Save size={16}/>{t('Save', '保存')}</button>
      </footer>
    </form>
  </dialog>;
}
