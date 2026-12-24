import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { keepWarm } from './lib/warmup.js';
import './styles/global.css';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Wake the serverless gateway and upstreams so the first run isn't a cold-start timeout.
keepWarm();
