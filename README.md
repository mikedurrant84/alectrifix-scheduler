# Alectrifix Mobile Scheduler

A mobile-first scheduler built with React, TypeScript and Vite. Schedule data comes only from the connected ServiceM8 account; there is no sample schedule or offline demo mode.

## Start the app

1. Open this folder in Visual Studio Code.
2. In the integrated terminal, run `npm_config_cache=/private/tmp/alectrifix-npm-cache npm install` once to install the app packages. This Mac's existing npm cache folder is not writable, so the command uses a fresh temporary cache.
3. Run `npm run dev` and open the local address Vite prints (usually `http://localhost:5173`).
4. To view a phone-sized layout, use the browser's responsive device view or open the local address on a phone connected to the same Wi-Fi using the Network address printed by Vite.

Before using the scheduler, connect to ServiceM8. Use **Staff planner** to see jobs grouped by electrician, or **Dispatch board** for a time-based view. The Day, Week and Fortnight controls change the visible period. Select any job to open its detail panel; the unallocated section lists jobs still waiting for an assignment.

## Private hosted test deployment

A Render web service is configured in `render.yaml`. It serves the built app and its API from the same service, requires a browser sign-in, and keeps ServiceM8 writes disabled by default. Treat this as a private pilot, not a finished production service.

To publish it for testing:

1. Create a **private** GitHub repository for this app and push the project files. `.env.local` is excluded by `.gitignore`; never add it or paste its contents into GitHub.
2. In Render, connect that private repository and create a Blueprint from its `render.yaml` file.
3. Set the prompted `APP_USERNAME` and `APP_PASSWORD` values in Render. Use a unique password of at least 20 characters. This is the browser sign-in for the hosted test site.
4. Leave `SERVICEM8_WRITES_ENABLED` set to `false` initially. Add the ServiceM8 API key and a separate strong `SCHEDULER_ACCESS_CODE` in Render only when you are ready to connect live business data. The app will remain read-only until writes are deliberately enabled.
5. Leave the iCloud feed variables blank for now. A public iCloud link grants read access to anyone who gets it; use a newly rotated link only if you accept that exposure.

Render can automatically redeploy after pushes to the connected Git branch, making later tweaks straightforward. The free service sleeps after 15 minutes without traffic and can take about a minute to wake up, so it is for testing rather than dependable daily use. See [Render's free service limits](https://render.com/docs/free) and [automatic deploys from connected Git providers](https://render.com/docs/git-provider).

## Project shape

- `src/services/types.ts` defines the ServiceM8 schedule data types.
- `src/App.tsx` contains the scheduling views and interactions.
- `src/styles.css` contains responsive desktop and mobile styling.

ServiceM8 credentials stay in the local backend environment and are never sent to the browser. A separately hosted backend with sign-in is needed before live use outside this local development setup.

## Optional personal iCloud calendar

The Dispatch Board has a separate read-only personal calendar lane above the staff rows. To connect it locally, add these values to `.env.local` (never paste the feed link into chat):

- `ICLOUD_CALENDAR_ICS_URL`: the iCalendar (`webcal://` or `https://`) link for the calendar.
- `ICLOUD_CALENDAR_ACCESS_CODE`: a separate private code that you enter in the scheduler when you tap **Connect**.

**Privacy:** iCloud’s shareable calendar link is public to anyone who obtains it. Only enable Public Calendar and copy its link if you are comfortable with that. The app keeps the link on the local backend and does not send it to the browser, but the link itself grants read access. We have not created or accessed a calendar link. A private iCloud calendar requires authenticated access instead of a public ICS feed.

After configuring the feed and code, restart `npm run dev`, open the Dispatch Board, and tap **Connect** on the Personal / iCloud row. It fetches read-only events for the displayed date range. The local access code is held in the current browser session only. Before deployment, add individual sign-in and keep this feed restricted to your own account.

## ServiceM8 connection

The app can read scheduled activities, jobs, customers, staff, notes and attachments from ServiceM8. It also includes a create/edit booking form. Live saves are disabled by default and require explicit approval before enabling.

1. In ServiceM8, create a private application/API key for this account. ServiceM8's official guidance describes private API keys for integrations used with one account.
2. Copy `.env.example` to `.env.local` in this folder. Add the API key to `SERVICEM8_API_KEY` and choose a strong, private value for `SCHEDULER_ACCESS_CODE`. Leave `SERVICEM8_WRITES_ENABLED=false`. Do not send either value in chat. The API key is only used by the local backend.
3. Restart the local app with `npm run dev`. Tap **Connect ServiceM8** and enter the access code when prompted. The schedule is loaded directly from ServiceM8. The customer list is fetched when you open **New ServiceM8 booking**.
4. The local access code protects the backend route while the development app is reachable on your Wi-Fi. Keep it private and disconnect from ServiceM8 when finished.

This is a local development connection. A separately hosted backend with user sign-in is needed before using live business data outside this trusted local setup. The API key is not added to the frontend, and the app does not store live results in browser storage.

### Booking editor scope

The form can create a job for an existing ServiceM8 customer with or without scheduling it, or create a new customer before creating the job. Choosing an existing customer fills in the address saved on that customer record; check and adjust the job address if the work is at another location. Unscheduled work orders appear in **Unallocated jobs** for the chosen job date. Creating a new customer writes that customer record to ServiceM8 immediately, so it is available to select for the booking. These live changes are controlled by `SERVICEM8_WRITES_ENABLED`.
