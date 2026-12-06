import 'antd/dist/reset.css';
import '@fontsource-variable/bricolage-grotesque/wght.css';
import '@fontsource-variable/inter/wght.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/vietnamese-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/vietnamese-500.css';
import './presentation/styles.css';
import './presentation/styles/public.css';
import './presentation/styles/buyer.css';
import './presentation/styles/buyer-account.css';
import './presentation/styles/provider.css';
import './presentation/styles/ops.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './presentation/app/App';

const root = document.getElementById('root');

if (!root) {
  throw new Error('KhÃ´ng tÃ¬m tháº¥y pháº§n tá»­ #root Ä‘á»ƒ khá»Ÿi táº¡o Emukey.');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
