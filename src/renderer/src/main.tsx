import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import App from './App'

// Apply persisted theme before initial render to prevent flash of unstyled theme
try {
  const t = localStorage.getItem('app_theme')
  if (t === 'glass') {
    document.documentElement.setAttribute('data-theme', 'glass')
    document.documentElement.setAttribute('data-theme-mode', 'glass')
    document.documentElement.classList.add('dark', 'glass')
  } else if (t === 'light') {
    document.documentElement.setAttribute('data-theme', 'light')
    document.documentElement.setAttribute('data-theme-mode', 'light')
    document.documentElement.classList.remove('dark', 'glass')
  } else if (t === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.documentElement.setAttribute('data-theme-mode', 'dark')
    document.documentElement.classList.add('dark')
    document.documentElement.classList.remove('glass')
  }
} catch {}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
