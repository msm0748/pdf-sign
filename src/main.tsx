import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/dancing-script/500.css'
import '@fontsource/great-vibes'
import '@fontsource/pacifico'
import '@fontsource/caveat/500.css'
import '@fontsource/satisfy'
import '@fontsource/sacramento'
import '@fontsource/allura'
import '@fontsource/homemade-apple'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
