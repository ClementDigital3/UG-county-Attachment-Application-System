# County Attachment Application System

Digital attachment application portal for the County Government of Uasin Gishu.

The system handles the full attachment workflow: student application, department review, HR final review, NITA processing, supervisor assignment, joining-letter release, reporting, and student tracking.

## Current Status

The system is ready for demos, pilots, and controlled internal deployment.

Before full public county-wide production use, the items in `Production Readiness` and `ROADMAP.md` should be completed or formally accepted by county IT and HR leadership.

## Main Users

- Students applying for county attachment.
- Department reviewers checking applications under HR control.
- HR officers managing intake periods, decisions, NITA workflow, supervisors, reports, communication, and joining letters.
- County IT or developers maintaining deployment, configuration, security, and integrations.

## Main Features

- Student online application and tracking dashboard.
- Intake period control with quarterly windows and deadline auto-closure.
- Department review workflow controlled from the HR side.
- HR final review queue and admission/rejection decisions.
- NITA document workflow with county-endorsed document generation.
- PostgreSQL storage for records, sessions, and uploaded/generated files.
- Joining-letter generation and student download.
- Supervisor directory, demo supervisor loading, assignment, and CSV export.
- HR reports for department, institution, and education-level distribution.
- Email/SMS notification integration points.
- Public AI assistant widget for student guidance and general questions when OpenAI is configured.

## System Architecture

### Application

- Node.js
- Express
- EJS server-rendered views
- PostgreSQL for data, sessions, and files
- Uploaded/generated documents stored in the `stored_files` table (`BYTEA`)

### Storage & Performance Indexes

PostgreSQL is the only active storage backend. Tables are created automatically on first start (`database.js`):

- `applications` - one row per application; searchable columns plus the full record in a `data` JSONB column
- `department_admins`, `settings`, `pending_sms`
- `sessions` - login sessions; expired rows are swept every 15 minutes
- `stored_files` - uploaded and generated documents

Indexes:
- **`idx_applications_id_number`** on `id_number` for student status tracking.
- **`idx_applications_submitted_placement`** on `(submitted_at DESC, placement_number DESC)` for HR and admin queue sorting.
- **`idx_sessions_expires`** on `expires_at` for session pruning.

`STORAGE_ROOT` is only a temporary workspace used while files are being uploaded or generated before being stored in PostgreSQL.

### PostgreSQL Setup (County Windows Server)

1. Install PostgreSQL for Windows (EDB installer from postgresql.org). Keep the default port `5432` and note the `postgres` superuser password.
2. Open **SQL Shell (psql)** as `postgres` and create the app user and database:

   ```sql
   CREATE USER attachment_app WITH PASSWORD 'choose-a-strong-password';
   CREATE DATABASE attachment_application_system OWNER attachment_app;
   ```

3. In the app `.env` set:

   ```text
   DATABASE_URL=postgresql://attachment_app:choose-a-strong-password@127.0.0.1:5432/attachment_application_system
   DATABASE_SSL=false
   ```

   Avoid `@`, `#`, `/` and `:` in the database password; they break the `DATABASE_URL` address.

4. `npm install`, then restart the NSSM service. Tables are created on first start.
5. Back up the database regularly, e.g. a scheduled task running
   `pg_dump -Fc -U attachment_app attachment_application_system -f D:\backups\attachment.dump`.

### Notifications

The code supports:

- SMTP email
- Twilio SMS

Email should be treated as the primary official notification channel unless SMS delivery is fully validated in production.

### AI Assistant and Testing Feedback Widgets

The student-facing pages include two floating, circular action widgets positioned on the bottom-right of the screen:

- **Ask County Assistant:** A green circular toggle button (`bottom: 1.2rem; right: 1.2rem;`) that opens an AI chat panel directly above it. It works in two modes:
  - live AI mode when `OPENAI_API_KEY` is configured.
  - fallback guidance mode when the live AI provider is unavailable.
- **System Feedback:** A gold circular toggle button (`bottom: 5.2rem; right: 1.2rem;`) that opens a tester feedback form. Feedback submissions are transmitted via AJAX, protected by CSRF, rate-limited, and recorded directly to the HR audit trail for review.

Both widgets are highly optimized for mobile devices (including Xiaomi/Redmi viewports) utilizing direct inline `onclick` event handlers and pointer-events locks to prevent event swallowing.

## Application Workflow

1. HR opens an application period and sets the deadline.
2. Student opens the public site and confirms that an intake window is open.
3. Student accepts county terms and conditions.
4. Student fills the application form and uploads the required documents.
5. The system creates the application record and tracking number.
6. The system generates the county-endorsed NITA document.
7. Department reviewer checks the application and either verifies, rejects, or requests correction.
8. Verified applications move to the HR queue.
9. HR checks NITA completion and makes the final decision.
10. HR admits or rejects the student.
11. HR assigns a supervisor where applicable.
12. Student downloads the joining letter after admission.

## Required Student Documents

Student uploads are restricted to supported document formats.

General student documents:

- PDF
- DOCX

NITA workflow documents:

- PDF

NITA remains PDF-only because the system processes and generates PDF-based NITA documents.

## Intake Periods

The system uses four attachment windows:

- January - March (3rd Quarter)
- April - June (4th Quarter)
- July - September (1st Quarter)
- October - December (2nd Quarter)

HR can open or close each period. Once the saved deadline is reached, the student application flow closes automatically even if the period was marked open.

## HR Portal

HR can:

- manage application periods and deadlines
- manage department reviewer access
- review verified applications
- admit or reject applications
- manage NITA workflow completion
- assign supervisors
- send communications
- download reports and CSV exports
- manage HR account credentials

## Department Review

Department review is controlled from the HR portal.

Department reviewers can:

- view applications for their assigned department
- edit applicant details where allowed
- review documents
- request corrections
- verify applications
- reject applications
- freeze or restore records

Department reviewers cannot:

- make final HR admission decisions
- bypass their department scope
- upload or release joining letters

## Supervisor Workflow

The system includes a supervisor assignment workflow.

Current capabilities:

- HR supervisor page
- demo supervisor loader for testing
- future HR-system API sync placeholders
- supervisor assignment on admitted student records
- assignment CSV export for printing

Future integration:

- the main HR system should expose an API for active staff supervisors
- this system will sync that supervisor list and allow HR to assign students to staff

Expected HR API configuration:

```env
HR_SUPERVISOR_API_URL=
HR_SUPERVISOR_API_TOKEN=
HR_SUPERVISOR_API_HEADER=Authorization
HR_SUPERVISOR_API_TOKEN_PREFIX=Bearer
```

## Reports

HR reports include:

- application totals
- department distribution
- institution distribution
- education-level distribution
- department capacity snapshot
- downloadable distribution CSV
- supervisor assignment CSV

These reports are intended to help HR view placement distribution and print summary documents.

## Local Setup

Install dependencies:

```bash
npm install
```

You need a running PostgreSQL server (see **PostgreSQL Setup** below).

Create the environment file:

```bash
copy .env.example .env
```

In `.env`, set at least `DATABASE_URL`, `SESSION_SECRET` (32+ characters) and `DEFAULT_ACCOUNT_PASSWORD` (8+ characters). The app will not start without `DEFAULT_ACCOUNT_PASSWORD`.

Start the app:

```bash
npm start
```

PowerShell may block `npm.ps1` depending on execution policy. In that case use:

```powershell
npm.cmd start
```

or:

```powershell
node server.js
```

Open:

- `http://localhost:3000`
- `http://localhost:3000/apply`
- `http://localhost:3000/track`
- `http://localhost:3000/hr-portal`

## Environment Variables

Use `.env.example` as the source of truth for environment names.

Core required values:

- `PORT`
- `SESSION_SECRET`
- `DATABASE_URL`
- `HR_USERNAME`
- `DEFAULT_ACCOUNT_PASSWORD`
- `DISPLAY_TIMEZONE`
- `HR_PORTAL_PATH`
- `ADMIN_PORTAL_PATH`

Optional integrations:

- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_SECURE`
- `SMTP_USER`
- `SMTP_PASS`
- `NOTIFICATIONS_EMAIL_FROM`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_FROM_NUMBER`
- `OPENAI_API_KEY`
- `OPENAI_ASSISTANT_MODEL`
- `HR_SUPERVISOR_API_URL`
- `HR_SUPERVISOR_API_TOKEN`

County NITA defaults are also configured through `.env.example`.

## County Server Deployment

The county server uses the project as a Windows service through NSSM. Run all commands in Command Prompt as Administrator.

### One-time: switching the server from MongoDB to PostgreSQL

1. Install PostgreSQL and create the database and user (see **PostgreSQL Setup** above).
2. Check the app folder before pulling:

   ```cmd
   cd C:\Users\user\Desktop\UG-county-Attachment-Application-System
   git remote -v
   git status
   ```

   `git remote -v` should point to `github.com/ClementDigital3/UG-county-Attachment-Application-System`. `git status` should be clean; if files are listed, someone edited code on the server - resolve that before pulling.
3. Pull and install (the update flow below).
4. Edit the server `.env`:
   - add `DATABASE_URL`, `DATABASE_SSL=false` and `DEFAULT_ACCOUNT_PASSWORD`
   - remove `MONGODB_URI`, `MONGODB_DB_NAME`, `HR_PASSWORD`, `DEVELOPER_PASSWORD` and `DEFAULT_DEPARTMENT_ADMIN_PASSWORD` (no longer used)
   - make sure `ALLOW_ANY_TEST_UPLOADS=false`
5. Restart the service, log in as `hr_admin`, `developer` and a department `admin` using `DEFAULT_ACCOUNT_PASSWORD`, and change every password in the admin console (see **Staff Accounts and Passwords**).
6. Schedule the `pg_dump` backup.

The new database starts empty apart from the default settings and accounts; old MongoDB records are not carried over.

### Updating the server

Typical update flow:

```cmd
cd C:\Users\user\Desktop\UG-county-Attachment-Application-System
git checkout county-deploy
git pull origin county-deploy
npm install
C:\Users\user\Downloads\nssm-2.24-101-g897c7ad\win64\nssm.exe restart UGCountyAttachmentApp
```

The NSSM restart command must be run from Command Prompt as Administrator.

Check service status:

```cmd
C:\Users\user\Downloads\nssm-2.24-101-g897c7ad\win64\nssm.exe status UGCountyAttachmentApp
```

Expected status:

```text
SERVICE_RUNNING
```

### If the app does not start

Check the service log (run `nssm edit UGCountyAttachmentApp` and look at the I/O tab for the log file path):

- `DEFAULT_ACCOUNT_PASSWORD must be set` - add it to `.env` (8+ characters).
- `Failed to connect to PostgreSQL` - the PostgreSQL Windows service is not running (`services.msc`), or the password in `DATABASE_URL` is wrong.
- `Cannot find module 'pg'` - run `npm install` again.
- Locked out of every account - run `npm run reset-passwords -- --yes`, then restart the service.

## Render Deployment

For Render:

- set all required environment variables
- set `DATABASE_URL` to a hosted PostgreSQL database and `DATABASE_SSL=require`
- set SMTP values if email is required
- set OpenAI values if the AI assistant should answer general questions
- redeploy after changing environment variables

## Production Readiness

Before county-wide production, confirm:

- domain and HTTPS are configured
- all exposed credentials and tokens are rotated
- PostgreSQL backups (`pg_dump`) are scheduled and a restore has been tested
- HR and department password policy is agreed
- audit retention policy is agreed
- email delivery is tested
- SMS delivery is tested if SMS will be used
- supervisor API ownership is agreed with the main HR system team
- support and escalation contacts are documented

## Key Files

- `server.js` - main routes, workflow rules, AI assistant, reports, and HR logic
- `database.js` - PostgreSQL access, schema, and file storage
- `file-storage.js` - file storage and download handling
- `notification-service.js` - email and SMS integration
- `joining-letter-template.js` - joining-letter generation
- `county-nita-pdf.js` - NITA PDF generation
- `views/apply.ejs` - student application form
- `views/track.ejs` - student tracking dashboard
- `views/hr-detail.ejs` - HR application review page
- `views/hr-supervisors.ejs` - supervisor sync and assignment page
- `views/admin-periods.ejs` - period, slot, and deadline settings
- `.env.example` - environment configuration template

## Staff Accounts and Passwords

On a new database the app creates these accounts, all with the password set in `DEFAULT_ACCOUNT_PASSWORD`:

- HR admin: username `HR_USERNAME` (default `hr_admin`)
- Developer: username `DEVELOPER_USERNAME` (default `developer`)
- One admin per department: username `admin`, chosen with the department on the login page

Log in and change each password in the admin console straight away.

To reset every account back to `DEFAULT_ACCOUNT_PASSWORD` and sign everyone out (for example after being locked out):

```cmd
npm run reset-passwords -- --yes
```

## Maintenance Notes

- Do not commit `.env`.
- Keep PostgreSQL credentials private.
- Rotate any token that was shared in chat, screenshots, or terminal logs.
- Use the `county-deploy` branch for county server pulls. `main` is the original development branch and is not deployed to the county server.
- Run `npm install` after pulling so new or updated packages are installed.
- Restart the NSSM service after pulling code on the county server.
