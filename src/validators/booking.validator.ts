import { z } from 'zod';

export const createBookingSchema = z.object({
  serviceId: z.string().uuid('Invalid service ID'),
  bookingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .refine((date) => {
      const bookingDate = new Date(date);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      return bookingDate >= today;
    }, 'Booking date must be today or in the future'),
  bookingTimeStart: z.preprocess(
    (value) => {
      if (value === null || value === undefined) return undefined;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed === '' ? undefined : trimmed;
      }
      return value;
    },
    z
      .string({ invalid_type_error: 'Time slot must use 24-hour HH:mm format' })
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time slot must use 24-hour HH:mm format')
      .optional(),
  ),
  registrationCount: z.preprocess(
    (value) => {
      if (value === undefined || value === null || value === '') return 1;
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        return Number(value.trim());
      }
      return value;
    },
    z
      .number({ invalid_type_error: 'Registration count must be a positive whole number' })
      .int('Registration count must be a positive whole number')
      .min(1, 'Registration count must be at least 1'),
  ),
});

export const cancelBookingSchema = z.object({
  reason: z
    .string()
    .min(10, 'Please provide a reason (at least 10 characters)')
    .max(500, 'Reason is too long'),
});

export const scanQRSchema = z.object({
  qrData: z.string().min(1, 'QR data is required'),
});

export const acceptQRSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
});

export const rejectQRSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
  reason: z
    .string()
    .min(5, 'Please provide a rejection reason')
    .max(500, 'Reason is too long'),
});
