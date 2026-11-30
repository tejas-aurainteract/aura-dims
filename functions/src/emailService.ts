/**
 * Aura DIMS - Transactional Email Service via Brevo
 * Company: Aurainteract Private Limited
 * Product: Aura Digital Information Management System (Aura DIMS)
 *
 * Implements reliable, secure transactional email notifications using Brevo HTTP API:
 * 1. User onboarding & welcome with setup/password reset link
 * 2. Password reset notification
 * 3. Content approval pending notification (to Department Head & Admins)
 * 4. Content approval decision notification (Approved / Rejected with reason to submitter)
 * 5. Project member assignment notifications
 */

export interface EmailRecipient {
  email: string;
  name?: string;
}

export interface SendEmailOptions {
  to: EmailRecipient[];
  subject: string;
  htmlContent: string;
  textContent?: string;
  tags?: string[];
}

export interface SendEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

// Brevo Configuration - strictly read from environment variables
const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

function getBrevoConfig() {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim() || 'info@aurainteract.com';
  const senderName = process.env.BREVO_SENDER_NAME?.trim() || 'Aurainteract Info';
  return { apiKey, senderEmail, senderName };
}

/**
 * Base email dispatcher calling Brevo Transactional Email REST endpoint.
 */
export async function sendBrevoEmail(options: SendEmailOptions): Promise<SendEmailResult> {
  const { apiKey, senderEmail, senderName } = getBrevoConfig();
  if (!apiKey) {
    console.warn('[Aura DIMS Email] BREVO_API_KEY environment variable is not configured. Skipping email dispatch.');
    return { success: false, error: 'BREVO_API_KEY environment variable is not configured.' };
  }

  if (!options.to || options.to.length === 0) {
    return { success: false, error: 'No recipients provided.' };
  }

  try {
    const payload = {
      sender: {
        name: senderName,
        email: senderEmail,
      },
      to: options.to.map((r) => ({
        email: r.email.trim().toLowerCase(),
        name: r.name || r.email.split('@')[0],
      })),
      subject: options.subject,
      htmlContent: options.htmlContent,
      textContent: options.textContent,
      tags: options.tags || ['aura-dims'],
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000); // 10s timeout

    const response = await fetch(BREVO_API_URL, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeout);

    const result = (await response.json()) as any;

    if (!response.ok) {
      const errMsg = result?.message || `HTTP ${response.status}: Failed to send email via Brevo`;
      console.error('[Aura DIMS Email] Brevo API Error:', errMsg, result);
      return { success: false, error: errMsg };
    }

    console.log(
      `[Aura DIMS Email] Sent "${options.subject}" to ${options.to.map((t) => t.email).join(', ')}. MessageId: ${result?.messageId}`
    );
    return { success: true, messageId: result?.messageId };
  } catch (err: any) {
    console.error('[Aura DIMS Email] Network or dispatch error:', err);
    return { success: false, error: err?.message || String(err) };
  }
}

/**
 * Shared HTML Email Layout Wrapper
 */
function wrapEmailTemplate(contentHtml: string, titleText: string): string {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${titleText}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 0;
      background-color: #f8fafc;
      color: #1e293b;
      -webkit-font-smoothing: antialiased;
    }
    .wrapper {
      max-width: 600px;
      margin: 24px auto;
      background-color: #ffffff;
      border-radius: 16px;
      border: 1px solid #e2e8f0;
      overflow: hidden;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
    }
    .header {
      background: linear-gradient(135deg, #0f766e 0%, #0d9488 100%);
      padding: 28px 32px;
      color: #ffffff;
    }
    .header h1 {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.025em;
    }
    .header p {
      margin: 4px 0 0 0;
      font-size: 12px;
      color: #ccfbf1;
      font-weight: 500;
    }
    .body {
      padding: 32px;
      line-height: 1.6;
      font-size: 14px;
    }
    .btn {
      display: inline-block;
      background-color: #0d9488;
      color: #ffffff !important;
      text-decoration: none;
      font-weight: 600;
      font-size: 13px;
      padding: 12px 24px;
      border-radius: 10px;
      margin: 18px 0;
      text-align: center;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
    }
    .badge-info { background-color: #f0fdfa; color: #0f766e; border: 1px solid #ccfbf1; }
    .badge-success { background-color: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; }
    .badge-danger { background-color: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
    .info-box {
      background-color: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 16px;
      margin: 16px 0;
      font-size: 13px;
    }
    .footer {
      background-color: #f8fafc;
      border-top: 1px solid #e2e8f0;
      padding: 20px 32px;
      font-size: 11px;
      color: #64748b;
      text-align: center;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="header">
      <h1>Aura DIMS</h1>
      <p>Aura Digital Information Management System • Aurainteract</p>
    </div>
    <div class="body">
      ${contentHtml}
    </div>
    <div class="footer">
      <p>This is an automated system notification from Aura DIMS (Asia/Kolkata).</p>
      <p>&copy; ${new Date().getFullYear()} Aurainteract Private Limited. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`;
}

// ==============================================================================
// 1. User Provisioning & Welcome Email
// ==============================================================================

export interface WelcomeEmailParams {
  toEmail: string;
  displayName: string;
  role: string;
  departmentName?: string;
  setupLink?: string;
  temporaryPassword?: string;
}

export async function sendUserWelcomeEmail(params: WelcomeEmailParams): Promise<SendEmailResult> {
  const roleNameMap: Record<string, string> = {
    admin: 'Administrator',
    department_head: 'Department Head',
    creator: 'Department Member (Contributor)',
    viewer: 'Department Member (Viewer)',
  };
  const roleDisplayName = roleNameMap[params.role] || params.role;

  const contentHtml = `
    <h2 style="margin-top: 0; font-size: 17px; color: #0f172a;">Welcome to Aura DIMS, ${params.displayName}!</h2>
    <p>Your user account has been successfully provisioned for the Aura Digital Information Management System.</p>
    
    <div class="info-box">
      <div style="margin-bottom: 6px;"><strong>Email:</strong> ${params.toEmail}</div>
      <div style="margin-bottom: 6px;"><strong>Assigned Role:</strong> <span class="badge badge-info">${roleDisplayName}</span></div>
      ${params.departmentName ? `<div style="margin-bottom: 6px;"><strong>Department:</strong> ${params.departmentName}</div>` : ''}
      ${params.temporaryPassword ? `<div><strong>Initial Password:</strong> <code style="background: #e2e8f0; padding: 2px 6px; border-radius: 4px;">${params.temporaryPassword}</code></div>` : ''}
    </div>

    ${
      params.setupLink
        ? `
      <p>Please click the button below to set your permanent password and sign in to the platform:</p>
      <div style="text-align: center;">
        <a href="${params.setupLink}" class="btn" target="_blank" rel="noopener noreferrer">Activate Account & Set Password</a>
      </div>
      <p style="font-size: 11px; color: #64748b; word-break: break-all;">
        If the button does not work, copy and paste this link into your browser:<br>
        <a href="${params.setupLink}" style="color: #0d9488;">${params.setupLink}</a>
      </p>
    `
        : `
      <p>You can now sign in using your corporate credentials or contact your system administrator if you need password assistance.</p>
    `
    }
  `;

  return sendBrevoEmail({
    to: [{ email: params.toEmail, name: params.displayName }],
    subject: `Welcome to Aura DIMS - Account Provisioned (${roleDisplayName})`,
    htmlContent: wrapEmailTemplate(contentHtml, 'Welcome to Aura DIMS'),
    tags: ['aura-dims', 'onboarding', 'welcome'],
  });
}

// ==============================================================================
// 2. Password Reset Notification Email
// ==============================================================================

export interface PasswordResetEmailParams {
  toEmail: string;
  displayName?: string;
  resetLink: string;
}

export async function sendPasswordResetEmail(params: PasswordResetEmailParams): Promise<SendEmailResult> {
  const contentHtml = `
    <h2 style="margin-top: 0; font-size: 17px; color: #0f172a;">Reset Your Aura DIMS Password</h2>
    <p>Hello${params.displayName ? ` ${params.displayName}` : ''},</p>
    <p>A password reset request was submitted for your Aura DIMS account (<strong>${params.toEmail}</strong>).</p>
    
    <div style="text-align: center;">
      <a href="${params.resetLink}" class="btn" target="_blank" rel="noopener noreferrer">Reset Password</a>
    </div>

    <p style="font-size: 12px; color: #64748b;">
      This link is secure and time-sensitive. If you did not request this password reset, you can safely ignore this email; your account remains secure.
    </p>

    <p style="font-size: 11px; color: #94a3b8; word-break: break-all;">
      Direct link: <a href="${params.resetLink}" style="color: #0d9488;">${params.resetLink}</a>
    </p>
  `;

  return sendBrevoEmail({
    to: [{ email: params.toEmail, name: params.displayName }],
    subject: 'Aura DIMS - Password Reset Request',
    htmlContent: wrapEmailTemplate(contentHtml, 'Reset Your Password'),
    tags: ['aura-dims', 'auth', 'password-reset'],
  });
}

// ==============================================================================
// 3. Approval Submitted Notification Email (To Reviewers)
// ==============================================================================

export interface ApprovalSubmittedEmailParams {
  reviewerEmail: string;
  reviewerName: string;
  playlistTitle: string;
  submitterName: string;
  departmentName?: string;
  targetDisplayCount: number;
  approvalId: string;
}

export async function sendApprovalSubmittedEmail(
  params: ApprovalSubmittedEmailParams
): Promise<SendEmailResult> {
  const contentHtml = `
    <h2 style="margin-top: 0; font-size: 17px; color: #0f172a;">New Broadcast Submission Awaiting Review</h2>
    <p>Hello ${params.reviewerName},</p>
    <p>A new broadcast schedule publication has been submitted and is waiting for your review and approval:</p>
    
    <div class="info-box">
      <div style="margin-bottom: 6px;"><strong>Playlist Title:</strong> ${params.playlistTitle}</div>
      <div style="margin-bottom: 6px;"><strong>Submitted By:</strong> ${params.submitterName}</div>
      ${params.departmentName ? `<div style="margin-bottom: 6px;"><strong>Department:</strong> ${params.departmentName}</div>` : ''}
      <div><strong>Target Digital Displays:</strong> ${params.targetDisplayCount} digital display(s)</div>
    </div>

    <p>Please log in to Aura DIMS to inspect the playlist sequence, slide layouts, and schedule window before approving.</p>
  `;

  return sendBrevoEmail({
    to: [{ email: params.reviewerEmail, name: params.reviewerName }],
    subject: `[Pending Review] Broadcast Schedule: "${params.playlistTitle}"`,
    htmlContent: wrapEmailTemplate(contentHtml, 'Broadcast Awaiting Approval'),
    tags: ['aura-dims', 'approvals', 'submission'],
  });
}

// ==============================================================================
// 4. Approval Decision Email (To Submitter)
// ==============================================================================

export interface ApprovalDecisionEmailParams {
  submitterEmail: string;
  submitterName: string;
  playlistTitle: string;
  decision: 'approved' | 'rejected';
  reviewerName: string;
  rejectionReason?: string | null;
  targetDisplayCount: number;
}

export async function sendApprovalDecisionEmail(
  params: ApprovalDecisionEmailParams
): Promise<SendEmailResult> {
  const isApproved = params.decision === 'approved';
  const badgeClass = isApproved ? 'badge-success' : 'badge-danger';
  const decisionText = isApproved ? 'Approved' : 'Rejected';

  const contentHtml = `
    <h2 style="margin-top: 0; font-size: 17px; color: #0f172a;">
      Broadcast Submission ${decisionText}
    </h2>
    <p>Hello ${params.submitterName},</p>
    <p>Your broadcast submission for <strong>"${params.playlistTitle}"</strong> has been reviewed by <strong>${params.reviewerName}</strong>.</p>
    
    <div class="info-box">
      <div style="margin-bottom: 6px;"><strong>Status:</strong> <span class="badge ${badgeClass}">${decisionText.toUpperCase()}</span></div>
      <div style="margin-bottom: 6px;"><strong>Playlist:</strong> ${params.playlistTitle}</div>
      <div><strong>Target Digital Displays:</strong> ${params.targetDisplayCount} digital display(s)</div>
    </div>

    ${
      isApproved
        ? `
      <p style="color: #166534; font-weight: 500;">
        An immutable publication manifest has been authorized and queued for delivery to the target digital displays according to the schedule calendar.
      </p>
    `
        : `
      <div style="background-color: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 12px; margin: 16px 0;">
        <strong style="color: #991b1b; display: block; margin-bottom: 4px;">Reviewer Feedback / Rejection Reason:</strong>
        <p style="margin: 0; color: #7f1d1d; font-size: 13px;">${params.rejectionReason || 'No specific reason provided.'}</p>
      </div>
      <p>The schedule has been returned to <strong>draft</strong> state. You can update the playlist and submit again once the requested changes are addressed.</p>
    `
    }
  `;

  return sendBrevoEmail({
    to: [{ email: params.submitterEmail, name: params.submitterName }],
    subject: `[${decisionText}] Broadcast Submission: "${params.playlistTitle}"`,
    htmlContent: wrapEmailTemplate(contentHtml, `Broadcast Submission ${decisionText}`),
    tags: ['aura-dims', 'approvals', params.decision],
  });
}

// ==============================================================================
// 5. Project Membership Assignment Email
// ==============================================================================

export interface ProjectMemberAddedEmailParams {
  toEmail: string;
  displayName: string;
  projectName: string;
  role: string;
  addedByName: string;
}

export async function sendProjectMemberAddedEmail(
  params: ProjectMemberAddedEmailParams
): Promise<SendEmailResult> {
  const roleNameMap: Record<string, string> = {
    lead: 'Publisher (Can edit and publish to digital displays)',
    member: 'Contributor (Can author and edit compositions)',
    viewer: 'Viewer (Read-only access)',
  };
  const roleDescription = roleNameMap[params.role] || params.role;

  const contentHtml = `
    <h2 style="margin-top: 0; font-size: 17px; color: #0f172a;">Added to Project Workspace</h2>
    <p>Hello ${params.displayName},</p>
    <p>You have been enrolled into the project workspace <strong>"${params.projectName}"</strong> by ${params.addedByName}.</p>
    
    <div class="info-box">
      <div style="margin-bottom: 6px;"><strong>Project:</strong> ${params.projectName}</div>
      <div><strong>Your Project Role:</strong> <span class="badge badge-info">${roleDescription}</span></div>
    </div>

    <p>You can now collaborate on media assets, visual layouts, playlists, and broadcast schedules in this project.</p>
  `;

  return sendBrevoEmail({
    to: [{ email: params.toEmail, name: params.displayName }],
    subject: `Added to Project Workspace: "${params.projectName}"`,
    htmlContent: wrapEmailTemplate(contentHtml, 'Project Membership Updated'),
    tags: ['aura-dims', 'projects', 'membership'],
  });
}
