import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/helpers';
import { sendMail } from '../utils/mail';

const SUPPORT_INBOX_EMAIL = 'hello@digisit.in';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const sendContactMessage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const rawSubject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

    if (!rawName || !rawEmail || !rawMessage) {
      throw new AppError('Full name, email address, and message are required.', 400);
    }

    if (rawName.length > 120) {
      throw new AppError('Full name cannot exceed 120 characters.', 400);
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(rawEmail)) {
      throw new AppError('Please provide a valid email address.', 400);
    }

    if (rawMessage.length > 5000) {
      throw new AppError('Message cannot exceed 5000 characters.', 400);
    }

    const emailSubject = rawSubject
      ? `[FreeBie Contact] ${rawSubject.slice(0, 150)}`
      : `[FreeBie Contact] Inquiry from ${rawName}`;

    const safeName = escapeHtml(rawName);
    const safeEmail = escapeHtml(rawEmail);
    const safeSubject = escapeHtml(rawSubject || 'General Support / Merchant Inquiry');
    const safeMessage = escapeHtml(rawMessage).replace(/\r?\n/g, '<br />');

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff;">
        <h2 style="margin: 0 0 16px; color: #0f172a; font-size: 20px;">New Message from FreeBie Website</h2>
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
          <tr>
            <td style="padding: 8px 0; color: #64748b; font-size: 13px; width: 130px;"><strong>Full Name:</strong></td>
            <td style="padding: 8px 0; color: #0f172a; font-size: 14px;">${safeName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; font-size: 13px;"><strong>Email Address:</strong></td>
            <td style="padding: 8px 0; color: #0f172a; font-size: 14px;"><a href="mailto:${safeEmail}" style="color: #2563eb;">${safeEmail}</a></td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #64748b; font-size: 13px;"><strong>Subject:</strong></td>
            <td style="padding: 8px 0; color: #0f172a; font-size: 14px;">${safeSubject}</td>
          </tr>
        </table>
        <div style="padding: 16px; background-color: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0;">
          <p style="margin: 0 0 8px; color: #64748b; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;"><strong>Message</strong></p>
          <p style="margin: 0; color: #1e293b; font-size: 14px; line-height: 1.6;">${safeMessage}</p>
        </div>
        <p style="margin: 16px 0 0; color: #94a3b8; font-size: 12px;">
          Sent via freebie.digisit.in contact form. Reply directly to respond to ${safeEmail}.
        </p>
      </div>
    `;

    await sendMail(SUPPORT_INBOX_EMAIL, emailSubject, html, rawEmail);

    res.status(200).json({
      success: true,
      message: `Your message has been sent to ${SUPPORT_INBOX_EMAIL}.`,
    });
  } catch (error) {
    next(error);
  }
};
