import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { AppError, generateOtp } from '../utils/helpers';
import { AuthRequest } from '../middlewares/auth.middleware';
import { sendSms } from '../config/sms';
import { getFirebaseAuth } from '../config/firebase';
import { sendMail } from '../utils/mail';

// ============================================
// CUSTOMER OTP LOGIN
// ============================================

export const sendOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { phone, role } = req.body;
    const requestedRole = (role || 'CUSTOMER').toString().toUpperCase();
    
    // Normalize to last 10 digits for database consistency
    const normalizedPhone = phone.length >= 10 ? phone.substring(phone.length - 10) : phone;

    // Generate OTP (force '123456' for local development mock numbers)
    const isMock = normalizedPhone.includes('9999999999') || 
                   normalizedPhone.includes('1234567890') || 
                   normalizedPhone.includes('0000000000') || 
                   normalizedPhone.includes('8888888888') ||
                   normalizedPhone.includes('8248387253') || 
                   normalizedPhone.includes('9159387253') || 
                   normalizedPhone.includes('9159384606');
    const otp = isMock ? '123456' : generateOtp();
    const expiresAt = new Date(Date.now() + parseInt(process.env.OTP_EXPIRY_MINUTES || '5') * 60 * 1000);

    // Find or create user depending on role
    let user = await prisma.user.findUnique({ where: { phone: normalizedPhone } });

    if (requestedRole === 'SERVICE_PROVIDER' || requestedRole === 'SP' || requestedRole === 'MOBILE_SP') {
      if (!user) {
        throw new AppError('No Service Provider account found with this phone number. Please register with your administrator.', 404);
      }
      if (user.role === 'CUSTOMER') {
        throw new AppError('This account is registered as a Customer. Please choose Customer login.', 400);
      }
    } else {
      // Customer login
      if (!user) {
        user = await prisma.user.create({
          data: { phone: normalizedPhone, role: 'CUSTOMER' },
        });
      }
      if (user.role !== 'CUSTOMER') {
        throw new AppError('This phone number is registered as a Service Provider. Please choose Service Provider login.', 400);
      }
    }

    // Invalidate previous OTPs
    await prisma.otp.updateMany({
      where: { phone: normalizedPhone, isVerified: false },
      data: { isVerified: true }, // Mark as "used" to invalidate
    });

    // Create new OTP
    await prisma.otp.create({
      data: {
        userId: user.id,
        phone: normalizedPhone,
        code: otp,
        purpose: 'LOGIN',
        expiresAt,
      },
    });

    // Send OTP via SMS
    await sendSms(normalizedPhone, `Your FreeBie verification code is: ${otp}. Valid for ${process.env.OTP_EXPIRY_MINUTES || 5} minutes.`);

    res.status(200).json({
      success: true,
      message: 'OTP sent successfully',
      data: { phone },
    });
  } catch (error) {
    next(error);
  }
};

export const verifyOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { phone, otp, name, age, gender } = req.body;

    let verifiedPhone = phone.length >= 10 ? phone.substring(phone.length - 10) : phone;

    // Check if OTP is a Firebase ID Token (starts with JWT header 'eyJ')
    if (otp && otp.startsWith('eyJ')) {
      // Verify Firebase ID Token
      let decodedToken;
      try {
        decodedToken = await getFirebaseAuth().verifyIdToken(otp);
      } catch (firebaseError: any) {
        throw new AppError(
          firebaseError?.message || 'Invalid or expired Firebase verification token. Please request a new OTP.',
          401
        );
      }
      const rawPhone = decodedToken.phone_number || '';
      
      if (!rawPhone) {
        throw new AppError('Firebase token does not contain a valid phone number', 400);
      }

      // Normalize phone number to last 10 digits for database consistency
      verifiedPhone = rawPhone.length >= 10 ? rawPhone.substring(rawPhone.length - 10) : rawPhone;

      // Standardize/normalize phone comparisons (matching suffix to tolerate varying country codes)
      const inputPhone = phone.length >= 10 ? phone.substring(phone.length - 10) : phone;
      if (phone && !verifiedPhone.endsWith(inputPhone)) {
        throw new AppError('Verified Firebase phone number does not match submitted phone number', 400);
      }

      // Store Firebase OTP verification check-in in the database for tracking
      await prisma.otp.create({
        data: {
          phone: verifiedPhone,
          code: otp.substring(otp.length - 6), // store signature trace
          purpose: 'LOGIN',
          isVerified: true,
          expiresAt: new Date(),
        },
      });

    } else {
      // Fallback: Traditional Database OTP Verification
      const normalizedInputPhone = phone.length >= 10 ? phone.substring(phone.length - 10) : phone;
      verifiedPhone = normalizedInputPhone;

      const validOtp = await prisma.otp.findFirst({
        where: {
          phone: normalizedInputPhone,
          code: otp,
          purpose: 'LOGIN',
          isVerified: false,
          expiresAt: { gt: new Date() },
        },
      });

      if (!validOtp) {
        throw new AppError('Invalid or expired OTP', 400);
      }

      // Mark OTP as verified
      await prisma.otp.update({
        where: { id: validOtp.id },
        data: { isVerified: true },
      });
    }

    // Get or create user
    let user = await prisma.user.findUnique({
      where: { phone: verifiedPhone },
      include: { customerProfile: true, serviceProvider: true },
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          phone: verifiedPhone,
          role: 'CUSTOMER',
          name: name ? name.trim() : undefined,
        },
        include: { customerProfile: true, serviceProvider: true },
      });
    } else {
      if (!user.isActive || user.isDeleted) {
        throw new AppError('Your account has been disabled. Please contact support.', 403);
      }
      if (user.role !== 'CUSTOMER') {
        throw new AppError(
          'This phone number is already registered as a Service Provider or Admin. Please use Service Provider login or another mobile number for Customer login.',
          400
        );
      }
      if (name && name.trim()) {
        user = await prisma.user.update({
          where: { id: user.id },
          data: { name: name.trim() },
          include: { customerProfile: true, serviceProvider: true },
        });
      }
    }

    // Create or update customer profile if customer
    let customerProfile = user.customerProfile;
    
    const cleanName = name ? name.trim() : (user.name || 'User');
    if (!customerProfile) {
      customerProfile = await prisma.customerProfile.create({
        data: {
          userId: user.id,
          name: cleanName,
          age: age ? parseInt(age) : null,
          gender: gender || null,
          isProfileComplete: Boolean(cleanName && cleanName !== 'User'),
        },
      });
    } else if (name || age || gender) {
      customerProfile = await prisma.customerProfile.update({
        where: { id: customerProfile.id },
        data: {
          ...(name && { name: name.trim(), isProfileComplete: true }),
          ...(age && { age: parseInt(age) }),
          ...(gender && { gender }),
        },
      });
    }

    // Generate JWT tokens
    const tokens = generateTokens(user.id, user.phone, user.role, false);

    // Update last login
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        user: {
          id: user.id,
          name: user.name || customerProfile?.name || null,
          phone: user.phone,
          role: user.role,
          profile: customerProfile,
          serviceProvider: user.serviceProvider,
        },
        ...tokens,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// SP / SUPER ADMIN LOGIN
// ============================================

export const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { userId, password } = req.body;

    if (!userId || !password) {
      throw new AppError('User ID / Phone and password are required', 400);
    }

    const cleanUserId = userId.toString().trim();
    const phoneDigitsOnly = cleanUserId.replace(/\D/g, '');
    const phoneSuffix = phoneDigitsOnly.length >= 7 ? phoneDigitsOnly.slice(-10) : '';

    const source = (req.body as any).source;

    // Find all matching users by ID, phone (exact or suffix match), email, OR service provider details
    let candidates = await prisma.user.findMany({
      where: {
        OR: [
          { id: cleanUserId },
          { phone: cleanUserId },
          ...(phoneDigitsOnly ? [{ phone: phoneDigitsOnly }, { phone: `+91${phoneDigitsOnly}` }] : []),
          ...(phoneSuffix ? [
            { phone: phoneSuffix },
            { phone: `+91${phoneSuffix}` },
            { phone: { endsWith: phoneSuffix } }
          ] : []),
          { email: { equals: cleanUserId, mode: 'insensitive' } },
          { email: { startsWith: `${cleanUserId}@`, mode: 'insensitive' } },
          { name: { equals: cleanUserId, mode: 'insensitive' } },
          {
            serviceProvider: {
              OR: [
                { businessName: { equals: cleanUserId, mode: 'insensitive' } },
                { businessEmail: { equals: cleanUserId, mode: 'insensitive' } },
                { primaryContact: cleanUserId },
                { secondaryContact: cleanUserId },
                ...(phoneSuffix ? [
                  { primaryContact: { endsWith: phoneSuffix } },
                  { secondaryContact: { endsWith: phoneSuffix } },
                ] : [])
              ]
            }
          }
        ]
      },
      include: {
        serviceProvider: true,
        superAdminProfile: true,
      },
    });

    // Fallback: If no user found directly, check if a ServiceProviderProfile matches cleanUserId and fetch its linked users
    if (candidates.length === 0) {
      const spProfile = await prisma.serviceProviderProfile.findFirst({
        where: {
          OR: [
            { businessName: { equals: cleanUserId, mode: 'insensitive' } },
            { businessEmail: { equals: cleanUserId, mode: 'insensitive' } },
            { primaryContact: cleanUserId },
            { secondaryContact: cleanUserId },
            ...(phoneSuffix ? [
              { primaryContact: { endsWith: phoneSuffix } },
              { secondaryContact: { endsWith: phoneSuffix } },
            ] : [])
          ]
        },
        include: {
          users: {
            include: {
              serviceProvider: true,
              superAdminProfile: true,
            },
          },
        },
      });

      if (spProfile && spProfile.users.length > 0) {
        candidates = spProfile.users;
      }
    }

    if (candidates.length === 0) {
      throw new AppError('No account found for this mobile number or user ID. Please check your credentials.', 401);
    }

    // Prefer non-CUSTOMER accounts if multiple roles share a phone/email
    const nonCustomerCandidates = candidates.filter((c) => c.role !== 'CUSTOMER');
    let pool = nonCustomerCandidates.length > 0 ? nonCustomerCandidates : candidates;

    // For web logins, try non-MOBILE_SP accounts first when multiple accounts share an identifier,
    // while still keeping MOBILE_SP accounts eligible to sign in with read-only staff access.
    if (source === 'web') {
      pool = [...pool].sort((a, b) => {
        const aIsStaff = a.role === 'MOBILE_SP' ? 1 : 0;
        const bIsStaff = b.role === 'MOBILE_SP' ? 1 : 0;
        return aIsStaff - bIsStaff;
      });
    }

    const cleanPassword = password.toString();
    const trimmedPassword = cleanPassword.trim();

    let user = pool[0];
    let isPasswordValid = false;

    for (const candidate of pool) {
      if (!candidate.isActive || !candidate.password) continue;
      let matched = await bcrypt.compare(cleanPassword, candidate.password);
      if (!matched && trimmedPassword !== cleanPassword) {
        matched = await bcrypt.compare(trimmedPassword, candidate.password);
      }
      if (matched) {
        user = candidate;
        isPasswordValid = true;
        break;
      }
    }

    if (user.role === 'CUSTOMER') {
      throw new AppError('Please use OTP login for customer accounts', 400);
    }

    if (!user.isActive) {
      throw new AppError('Your account has been disabled. Please contact support.', 403);
    }

    if (!user.password) {
      throw new AppError('This account does not have a password configured. Please contact your administrator.', 401);
    }

    if (!isPasswordValid) {
      throw new AppError('Incorrect password. Please verify your password.', 401);
    }

    // Generate tokens
    const tokens = generateTokens(user.id, user.phone, user.role, user.mustChangePassword);

    // Update last login
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    let profileData = {};

    if (user.role === 'SUPER_ADMIN') {
      profileData = user.superAdminProfile || {};
    } else {
      profileData = {
        serviceProviderId: user.serviceProviderId,
        businessName: user.serviceProvider?.businessName,
        isDisabled: user.serviceProvider?.isDisabled,
      };
    }

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        user: {
          id: user.id,
          name: user.name || (user.role === 'SUPER_ADMIN'
            ? user.superAdminProfile?.name
            : user.serviceProvider?.businessName) || '',
          phone: user.phone,
          email: user.email,
          profilePic: user.profilePic,
          role: user.role,
          mustChangePassword: user.mustChangePassword,
          ...profileData,
        },
        ...tokens,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// PASSWORD CHANGE
// ============================================

export const changePassword = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userId = req.user!.id;

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user || !user.password) {
      throw new AppError('User not found or no password set', 404);
    }

    // Verify current password
    const cleanCurrent = currentPassword.toString();
    let isValid = await bcrypt.compare(cleanCurrent, user.password);
    if (!isValid && cleanCurrent.trim() !== cleanCurrent) {
      isValid = await bcrypt.compare(cleanCurrent.trim(), user.password);
    }
    if (!isValid) {
      throw new AppError('Current password is incorrect', 400);
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 12);

    // Update password and reset mustChangePassword flag
    await prisma.user.update({
      where: { id: userId },
      data: {
        password: hashedPassword,
        mustChangePassword: false,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Password changed successfully',
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// TOKEN REFRESH
// ============================================

export const refreshToken = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      throw new AppError('Refresh token is required', 400);
    }

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET!) as {
      id: string;
      phone: string;
      role: string;
    };

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, phone: true, role: true, isActive: true, mustChangePassword: true },
    });

    if (!user || !user.isActive) {
      throw new AppError('User not found or account is disabled', 401);
    }

    const tokens = generateTokens(user.id, user.phone, user.role, user.mustChangePassword);

    res.status(200).json({
      success: true,
      data: tokens,
    });
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      next(new AppError('Invalid refresh token', 401));
    } else {
      next(error);
    }
  }
};

// ============================================
// GET CURRENT USER
// ============================================

export const getCurrentUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        customerProfile: true,
        serviceProvider: true,
        superAdminProfile: true,
      },
    });

    if (!user) {
      throw new AppError('User not found', 404);
    }

    let profile = null;

    switch (user.role) {
      case 'CUSTOMER':
        profile = user.customerProfile;
        break;
      case 'SUPER_ADMIN':
        profile = user.superAdminProfile;
        break;
      case 'SP_SUPER_ADMIN':
      case 'MOBILE_SP':
        profile = {
          serviceProviderId: user.serviceProviderId,
          businessName: user.serviceProvider?.businessName,
          isDisabled: user.serviceProvider?.isDisabled,
        };
        break;
    }

    res.status(200).json({
      success: true,
      data: {
        id: user.id,
        name: user.name || user.serviceProvider?.businessName || user.superAdminProfile?.name || '',
        phone: user.phone,
        email: user.email,
        profilePic: user.profilePic,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
        profile,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Let a signed-in user edit their own account details and avatar only.
export const updateCurrentUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { name, profilePic } = req.body;
    const data: { name?: string; profilePic?: string | null } = {};

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        throw new AppError('Name cannot be empty', 400);
      }
      data.name = name.trim();
    }

    if (profilePic !== undefined) {
      if (profilePic !== null && (typeof profilePic !== 'string' || !/^https:\/\//i.test(profilePic))) {
        throw new AppError('Profile image must be a valid HTTPS URL', 400);
      }
      data.profilePic = profilePic;
    }

    if (Object.keys(data).length === 0) {
      throw new AppError('No profile changes were provided', 400);
    }

    const user = await prisma.user.update({
      where: { id: req.user!.id },
      data,
      select: { id: true, name: true, phone: true, email: true, profilePic: true, role: true },
    });

    res.status(200).json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
};

// ============================================
// DELETE CURRENT USER ACCOUNT
// ============================================

export const deleteCurrentUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, phone: true, email: true, isDeleted: true },
    });

    if (!existing || existing.isDeleted) {
      throw new AppError('User account not found', 404);
    }

    const suffix = `deleted_${Date.now()}_${userId.slice(0, 8)}`;

    await prisma.user.update({
      where: { id: userId },
      data: {
        isDeleted: true,
        isActive: false,
        deletedAt: new Date(),
        name: 'Deleted User',
        phone: `${suffix}_${existing.phone}`,
        email: existing.email ? `${suffix}_${existing.email}` : null,
        profilePic: null,
        magicToken: null,
        magicTokenExpires: null,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Account deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// LOGOUT
// ============================================

export const logout = async (req: AuthRequest, res: Response, next: NextFunction) => {
  res.status(200).json({
    success: true,
    message: 'Logged out successfully',
  });
};

// ============================================
// MAGIC LINK LOGIN
// ============================================

export const magicLogin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = req.body;
    if (!email) {
      throw new AppError('Email address is required.', 400);
    }

    const normalizedEmail = email.trim().toLowerCase();

    // 1. Find the user in database by email (case-insensitive)
    let user = await prisma.user.findFirst({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
      },
      include: {
        serviceProvider: true,
        superAdminProfile: true,
      },
    });

    // 2. Fallback: Search ServiceProviderProfile by businessEmail if user was created without user.email set
    if (!user) {
      const spProfile = await prisma.serviceProviderProfile.findFirst({
        where: {
          businessEmail: { equals: normalizedEmail, mode: 'insensitive' },
        },
        include: {
          users: true,
        },
      });

      if (spProfile && spProfile.users.length > 0) {
        // Link the first user associated with this service provider
        const spUser = spProfile.users[0];
        user = await prisma.user.update({
          where: { id: spUser.id },
          data: { email: normalizedEmail },
          include: {
            serviceProvider: true,
            superAdminProfile: true,
          },
        });
      }
    }

    if (!user) {
      throw new AppError('No account found with this email address.', 404);
    }

    if (!user.isActive) {
      throw new AppError('Your account has been disabled. Please contact support.', 403);
    }

    // Generate custom random token (like in Reshape Your Life)
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Update user record with magic token and expiry
    await prisma.user.update({
      where: { id: user.id },
      data: {
        magicToken: token,
        magicTokenExpires: expires,
      },
    });

    // Build the frontend Magic Link verification URL
    const configuredOrigins = (process.env.FRONTEND_URL || 'http://localhost:3001')
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''));

    // Dynamically detect caller's frontend origin from request headers (e.g. http://localhost:3001)
    const reqOrigin = (req.headers.origin as string | undefined)?.replace(/\/+$/, '');
    let refererOrigin: string | undefined;
    if (req.headers.referer) {
      try {
        refererOrigin = new URL(req.headers.referer as string).origin;
      } catch {}
    }

    const candidateOrigin = reqOrigin || refererOrigin;
    const isAllowedOrigin = candidateOrigin && (
      configuredOrigins.includes(candidateOrigin) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(candidateOrigin)
    );

    const frontendUrl = isAllowedOrigin
      ? candidateOrigin
      : (configuredOrigins.find((o) => o.includes('localhost:3001')) || configuredOrigins[0] || 'http://localhost:3001');

    const magicLink = `${frontendUrl}/login/magic-verify?token=${token}`;

    // Send the email using the local custom template
    const subject = 'Your FreeBie Sign-In Magic Link';
    const html = `
      <table border="0" cellpadding="0" cellspacing="0" width="100%" style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; padding: 40px 10px;">
        <tr>
          <td align="center">
            <table border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 600px; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
              
              <!-- Header Section -->
              <tr>
                <td align="center" style="padding: 30px 40px 20px 40px; border-bottom: 1px solid #f1f5f9;">
                  <div style="display: inline-block; padding: 10px; border-radius: 12px; background: linear-gradient(135deg, #34d399, #14b8a6); margin-bottom: 15px;">
                    <span style="font-size: 24px; color: #ffffff; font-weight: bold; line-height: 1;">FB</span>
                  </div>
                  <h2 style="color: #0f172a; font-weight: 800; font-size: 24px; margin: 0; letter-spacing: -0.025em;">FreeBie</h2>
                  <p style="color: #059669; font-size: 11px; font-weight: 700; margin: 4px 0 0 0; text-transform: uppercase; letter-spacing: 0.1em;">Service Marketplace</p>
                </td>
              </tr>

              <!-- Content Section -->
              <tr>
                <td style="padding: 40px;">
                  <p style="font-size: 16px; color: #334155; line-height: 1.6; margin: 0 0 16px 0;">Hello,</p>
                  <p style="font-size: 16px; color: #334155; line-height: 1.6; margin: 0 0 30px 0;">We received a request to log in to your FreeBie account securely. Please click the button below to sign in:</p>
                  
                  <!-- CTA Button -->
                  <table border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 30px 0;">
                    <tr>
                      <td align="center">
                        <a href="${magicLink}" target="_blank" style="background-color: #059669; color: #ffffff !important; padding: 14px 32px; text-decoration: none !important; font-weight: 700; border-radius: 12px; display: inline-block; font-size: 16px; box-shadow: 0 4px 6px -1px rgba(5, 150, 105, 0.2), 0 2px 4px -1px rgba(5, 150, 105, 0.1);">Sign In to FreeBie</a>
                      </td>
                    </tr>
                  </table>
                  
                  <p style="font-size: 14px; color: #64748b; line-height: 1.6; margin: 0 0 10px 0;">Alternatively, you can copy and paste the following link directly into your web browser:</p>
                  <p style="font-size: 12px; color: #0284c7; word-break: break-all; background-color: #f8fafc; padding: 14px; border-radius: 8px; border: 1px solid #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; margin: 0 0 30px 0;">
                    <a href="${magicLink}" target="_blank" style="color: #0284c7 !important; text-decoration: underline;">${magicLink}</a>
                  </p>
                  
                  <p style="font-size: 13px; color: #94a3b8; line-height: 1.6; margin: 0;">This secure link is valid for <strong>15 minutes</strong>. If you did not request this login, you can safely ignore this email.</p>
                </td>
              </tr>

              <!-- Footer Section -->
              <tr>
                <td align="center" style="padding: 24px 40px; background-color: #f8fafc; border-top: 1px solid #f1f5f9;">
                  <p style="color: #94a3b8; font-size: 12px; margin: 0;">&copy; 2025 FreeBie. All rights reserved.</p>
                </td>
              </tr>

            </table>
          </td>
        </tr>
      </table>
    `;

    await sendMail(email, subject, html);

    res.status(200).json({
      success: true,
      message: 'Magic link sent successfully. Please check your inbox.',
    });
  } catch (error) {
    next(error);
  }
};

export const magicVerify = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.body;

    if (!token) {
      throw new AppError('Magic Link verification token is required.', 400);
    }

    // Find the user by magicToken
    const user = await prisma.user.findUnique({
      where: { magicToken: token },
      include: {
        serviceProvider: true,
        superAdminProfile: true,
      },
    });

    if (!user || !user.magicTokenExpires || user.magicTokenExpires < new Date()) {
      throw new AppError('This magic link is invalid or has already been used. Please request a new magic link.', 401);
    }

    if (!user.isActive) {
      throw new AppError('Your account has been disabled. Please contact support.', 403);
    }

    // Invalidate the token after verification
    await prisma.user.update({
      where: { id: user.id },
      data: {
        magicToken: null,
        magicTokenExpires: null,
      },
    });

    // Generate tokens
    const tokens = generateTokens(user.id, user.phone, user.role, user.mustChangePassword);

    // Update last login
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    let profileData = {};
    if (user.role === 'SUPER_ADMIN') {
      profileData = user.superAdminProfile || {};
    } else {
      profileData = {
        serviceProviderId: user.serviceProviderId,
        businessName: user.serviceProvider?.businessName,
        isDisabled: user.serviceProvider?.isDisabled,
      };
    }

    res.status(200).json({
      success: true,
      message: 'Magic Link login successful',
      data: {
        user: {
          id: user.id,
          name: user.name || (user.role === 'SUPER_ADMIN'
            ? user.superAdminProfile?.name
            : user.serviceProvider?.businessName) || '',
          phone: user.phone,
          role: user.role,
          mustChangePassword: user.mustChangePassword,
          ...profileData,
        },
        ...tokens,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ============================================
// HELPERS
// ============================================

const generateTokens = (userId: string, phone: string, role: string, mustChangePassword: boolean) => {
  const accessToken = jwt.sign(
    { id: userId, phone, role, mustChangePassword },
    process.env.JWT_SECRET!,
    { expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as any }
  );

  const refreshToken = jwt.sign(
    { id: userId, phone, role },
    process.env.JWT_REFRESH_SECRET!,
    { expiresIn: (process.env.JWT_REFRESH_EXPIRES_IN || '30d') as any }
  );

  return { accessToken, refreshToken };
};
