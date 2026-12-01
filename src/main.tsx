import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { preloadWhenIdle } from './lib/lazyComponent'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// The dialogs' code arrives in the background, after the editor is up.
preloadWhenIdle()
