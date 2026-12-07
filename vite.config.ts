import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { serviceM8Plugin } from './server/servicem8.mjs'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const personalCalendar = {
    icsUrl: env.ICLOUD_CALENDAR_ICS_URL,
    accessCode: env.ICLOUD_CALENDAR_ACCESS_CODE,
  }
  const deploymentAuth = { username: env.APP_USERNAME, password: env.APP_PASSWORD }
  return {
    plugins: [react(), serviceM8Plugin(env.SERVICEM8_API_KEY, env.SCHEDULER_ACCESS_CODE, env.SERVICEM8_WRITES_ENABLED === 'true', personalCalendar, deploymentAuth)],
    preview: {
      allowedHosts: process.env.RENDER_EXTERNAL_HOSTNAME ? [process.env.RENDER_EXTERNAL_HOSTNAME] : [],
    },
  }
})
