import type { JsonObject, SwaggerUiOptions } from 'swagger-ui-express';

const authLock = [{ bearerAuth: [] }];
const publicAccess: Array<Record<string, string[]>> = [];

const jsonContent = (schema: JsonObject, example?: unknown): JsonObject => ({
  'application/json': {
    schema,
    ...(example !== undefined ? { example } : {}),
  },
});

const okResponse = (description: string) => ({
  description,
  content: jsonContent({ $ref: '#/components/schemas/SuccessResponse' }),
});

const authResponses = {
  '200': okResponse('Success'),
  '400': {
    description: 'Validation or bad request error',
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  },
  '401': {
    description: 'Missing, invalid, or expired Bearer JWT token',
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  },
  '403': {
    description: 'Forbidden — authenticated user lacks the required role',
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  },
};

const publicResponses = {
  '200': okResponse('Success'),
  '400': {
    description: 'Validation or bad request error',
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  },
};

function pathParam(name: string, description: string): JsonObject {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'string' },
  };
}

function queryParam(
  name: string,
  description: string,
  schema: JsonObject = { type: 'string' },
  required = false,
): JsonObject {
  return {
    name,
    in: 'query',
    required,
    description,
    schema,
  };
}

export function createSwaggerUiOptions(specUrl: string): SwaggerUiOptions {
  return {
    explorer: false,
    customSiteTitle: 'FreeBiz API Documentation',
    swaggerOptions: {
      url: specUrl,
      persistAuthorization: true,
      displayRequestDuration: true,
      filter: true,
      tryItOutEnabled: true,
      docExpansion: 'list',
      defaultModelsExpandDepth: 1,
    },
  };
}

export function buildOpenApiSpec(
  currentOrigin?: string,
  apiPrefix = '/api/v1',
): JsonObject {
  const normalizedPrefix = apiPrefix.startsWith('/') ? apiPrefix : `/${apiPrefix}`;
  const servers: Array<{ url: string; description: string }> = [];

  if (currentOrigin) {
    servers.push({
      url: currentOrigin,
      description: 'Current Server',
    });
  }

  const prodOrigin = 'https://api.digisit.in:8443';
  if (currentOrigin !== prodOrigin) {
    servers.push({
      url: prodOrigin,
      description: 'Production API Server',
    });
  }

  const localOrigin = `http://localhost:${process.env.PORT || 8443}`;
  if (currentOrigin !== localOrigin) {
    servers.push({
      url: localOrigin,
      description: 'Local Development Server',
    });
  }

  const p = (subPath: string) => `${normalizedPrefix}${subPath}`;

  return {
    openapi: '3.0.3',
    info: {
      title: 'FreeBiz / Freebie API',
      version: '1.0.0',
      description: [
        'Complete REST API documentation for FreeBiz / Freebie.',
        '',
        '### Authentication (Bearer JWT)',
        '- Endpoints **with a lock icon** require `Authorization: Bearer <accessToken>` (`authenticate` middleware).',
        '- Endpoints **without a lock icon** are public (`security: []`) and do not require a Bearer token.',
        '- Obtain an access token from `POST /api/v1/auth/login` (SP / Super Admin) or `POST /api/v1/auth/customer/verify-otp` (Customer), click **Authorize**, and paste **only the raw JWT** (Swagger adds `Bearer ` automatically).',
      ].join('\n'),
    },
    servers,
    tags: [
      { name: 'System', description: 'Health checks, connectivity handshake & public metadata' },
      { name: 'Auth', description: 'Customer OTP, SP/Admin password & magic-link authentication' },
      { name: 'Customer', description: 'Customer profile management (Role: CUSTOMER)' },
      { name: 'Services', description: 'Public discovery & SP/Admin service management' },
      { name: 'Bookings', description: 'Customer service bookings (Role: CUSTOMER)' },
      { name: 'QR', description: 'QR validation & redemption (Role: SP_SUPER_ADMIN / MOBILE_SP)' },
      { name: 'Ratings', description: 'Booking & service ratings' },
      { name: 'Upload', description: 'S3 media uploads (Authenticated)' },
      { name: 'SP Portal', description: 'Service Provider portal endpoints' },
      { name: 'Admin', description: 'Super Admin dashboard, providers, categories & logs (Role: SUPER_ADMIN)' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Paste your JWT access token (do NOT include the "Bearer " prefix; Swagger adds it automatically).',
        },
      },
      schemas: {
        SuccessResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string', example: 'Operation successful' },
            data: { type: 'object', additionalProperties: true },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            error: {
              type: 'object',
              properties: {
                code: { type: 'string', example: 'UNAUTHORIZED' },
                message: { type: 'string', example: 'Please provide a valid authentication token' },
              },
            },
          },
        },
      },
    },
    paths: {
      // ============================================
      // SYSTEM & HEALTH (PUBLIC - NO AUTH LOCK)
      // ============================================
      '/': {
        get: {
          tags: ['System'],
          summary: 'Root server health status',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Health check endpoint',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      [p('')]: {
        get: {
          tags: ['System'],
          summary: 'API v1 health status',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      [p('/system/ping')]: {
        get: {
          tags: ['System'],
          summary: 'Lightweight ping check',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      [p('/system/client-connect')]: {
        post: {
          tags: ['System'],
          summary: 'Client device connection handshake',
          security: publicAccess,
          requestBody: {
            required: false,
            content: jsonContent({
              type: 'object',
              properties: {
                clientType: { type: 'string', example: 'mobile' },
                platform: { type: 'string', example: 'android' },
                device: { type: 'string', example: 'Android Phone' },
                appVersion: { type: 'string', example: '1.0.0' },
                clientTime: { type: 'string', example: '2026-12-12T10:00:00Z' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/locations/india')]: {
        get: {
          tags: ['System'],
          summary: 'Get Indian states and cities master list',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      [p('/contact')]: {
        post: {
          tags: ['System'],
          summary: 'Submit website contact inquiry',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['name', 'email', 'message'],
              properties: {
                name: { type: 'string', example: 'Sathish' },
                email: { type: 'string', format: 'email', example: 'name@example.com' },
                subject: { type: 'string', example: 'Merchant Onboarding Query' },
                message: { type: 'string', example: 'Hi Freebie team, I would like to partner.' },
              },
            }),
          },
          responses: publicResponses,
        },
      },

      // ============================================
      // AUTH
      // ============================================
      [p('/auth/customer/send-otp')]: {
        post: {
          tags: ['Auth'],
          summary: 'Send Customer SMS OTP (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['phone'],
              properties: {
                phone: { type: 'string', example: '9876543210' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/customer/verify-otp')]: {
        post: {
          tags: ['Auth'],
          summary: 'Verify Customer Firebase ID Token or SMS OTP (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['phone', 'otp'],
              properties: {
                phone: { type: 'string', example: '9876543210' },
                otp: { type: 'string', example: '123456' },
                name: { type: 'string', example: 'John Doe' },
                age: { type: 'string', example: '25' },
                gender: { type: 'string', example: 'Male' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/login')]: {
        post: {
          tags: ['Auth'],
          summary: 'SP / Staff / Super Admin Login (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['userId', 'password'],
              properties: {
                userId: { type: 'string', example: 'admin@digisit.in' },
                password: { type: 'string', example: 'Admin@123' },
                source: { type: 'string', enum: ['web', 'mobile'], example: 'web' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/magic-login')]: {
        post: {
          tags: ['Auth'],
          summary: 'Send passwordless magic login email (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['email'],
              properties: {
                email: { type: 'string', format: 'email', example: 'owner@business.com' },
                role: { type: 'string', enum: ['sp', 'superadmin'], example: 'sp' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/magic-verify')]: {
        post: {
          tags: ['Auth'],
          summary: 'Verify magic login token (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['token'],
              properties: {
                token: { type: 'string' },
                email: { type: 'string', format: 'email', nullable: true },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/refresh-token')]: {
        post: {
          tags: ['Auth'],
          summary: 'Refresh JWT access token (Public)',
          security: publicAccess,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['refreshToken'],
              properties: {
                refreshToken: { type: 'string' },
              },
            }),
          },
          responses: publicResponses,
        },
      },
      [p('/auth/change-password')]: {
        post: {
          tags: ['Auth'],
          summary: 'Change current user password (Auth Required)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['currentPassword', 'newPassword', 'confirmPassword'],
              properties: {
                currentPassword: { type: 'string' },
                newPassword: { type: 'string', example: 'NewPass@123' },
                confirmPassword: { type: 'string', example: 'NewPass@123' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/auth/me')]: {
        get: {
          tags: ['Auth'],
          summary: 'Get authenticated user profile (Auth Required)',
          security: authLock,
          responses: authResponses,
        },
        put: {
          tags: ['Auth'],
          summary: 'Update authenticated user profile (Auth Required)',
          security: authLock,
          requestBody: {
            required: false,
            content: jsonContent({
              type: 'object',
              properties: {
                name: { type: 'string' },
                email: { type: 'string', format: 'email' },
                profilePic: { type: 'string', nullable: true },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/auth/logout')]: {
        post: {
          tags: ['Auth'],
          summary: 'Logout authenticated user (Auth Required)',
          security: authLock,
          responses: authResponses,
        },
      },

      // ============================================
      // CUSTOMER (ROLE: CUSTOMER)
      // ============================================
      [p('/customer/profile')]: {
        get: {
          tags: ['Customer'],
          summary: 'Get customer profile (Role: CUSTOMER)',
          security: authLock,
          responses: authResponses,
        },
        patch: {
          tags: ['Customer'],
          summary: 'Update customer profile (Role: CUSTOMER)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              properties: {
                name: { type: 'string', example: 'Aarav' },
                age: { type: 'integer', minimum: 1, maximum: 120, example: 24 },
                gender: { type: 'string', example: 'Male' },
                profilePicture: { type: 'string', nullable: true },
                address: { type: 'string', example: 'Anna Nagar' },
                city: { type: 'string', example: 'Chennai' },
                state: { type: 'string', example: 'Tamil Nadu' },
                latitude: { type: 'number', example: 13.0827 },
                longitude: { type: 'number', example: 80.2707 },
              },
            }),
          },
          responses: authResponses,
        },
      },

      // ============================================
      // SERVICES (PUBLIC DISCOVERY + PROTECTED MANAGEMENT)
      // ============================================
      [p('/services')]: {
        get: {
          tags: ['Services'],
          summary: 'List active services with filters (Public)',
          security: publicAccess,
          parameters: [
            queryParam('serviceType', 'Filter by service type', { type: 'string', enum: ['FREE', 'DISCOUNTED'] }),
            queryParam('category', 'Filter by provider category name (e.g. Fitness, Food)'),
            queryParam('city', 'Filter by city (used when coordinates are omitted)'),
            queryParam('latitude', 'Latitude for nearby radius lookup'),
            queryParam('longitude', 'Longitude for nearby radius lookup'),
            queryParam('maxDistance', 'Max distance in meters (max 5000)'),
            queryParam('minDiscount', 'Minimum discount percentage'),
            queryParam('search', 'Search business name, address, or city'),
            queryParam('page', 'Page number', { type: 'string', default: '1' }),
            queryParam('limit', 'Items per page', { type: 'string', default: '20' }),
          ],
          responses: publicResponses,
        },
        post: {
          tags: ['Services'],
          summary: 'Create a service (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: [
                'serviceType',
                'serviceDetail',
                'contactNumber',
                'address',
                'city',
                'latitude',
                'longitude',
                'specialInstructions',
                'termsAndConditions',
                'media',
              ],
              properties: {
                serviceType: { type: 'string', enum: ['FREE', 'DISCOUNTED'] },
                serviceDetail: { type: 'string' },
                contactNumber: { type: 'string' },
                address: { type: 'string' },
                city: { type: 'string' },
                latitude: { type: 'number' },
                longitude: { type: 'number' },
                specialInstructions: { type: 'string' },
                termsAndConditions: { type: 'string' },
                actualPrice: { type: 'number', nullable: true },
                discountedPrice: { type: 'number', nullable: true },
                parentId: { type: 'string', format: 'uuid', nullable: true },
                startDate: { type: 'string', nullable: true },
                endDate: { type: 'string', nullable: true },
                media: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      mediaType: { type: 'string', enum: ['PHOTO', 'VIDEO'] },
                      mediaUrl: { type: 'string' },
                      thumbnailUrl: { type: 'string', nullable: true },
                      order: { type: 'number' },
                    },
                  },
                },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/services/categories')]: {
        get: {
          tags: ['Services'],
          summary: 'List active service categories for discovery (Public)',
          security: publicAccess,
          responses: publicResponses,
        },
      },
      [p('/services/home/categories')]: {
        get: {
          tags: ['Services'],
          summary: 'Get home screen service tier counts (Public)',
          security: publicAccess,
          parameters: [queryParam('city', 'Optional city filter')],
          responses: publicResponses,
        },
      },
      [p('/services/nearby')]: {
        get: {
          tags: ['Services'],
          summary: 'List nearby services from other providers (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          parameters: [
            queryParam('serviceType', 'Filter by service type', { type: 'string', enum: ['FREE', 'DISCOUNTED'] }),
          ],
          responses: authResponses,
        },
      },
      [p('/services/{id}')]: {
        get: {
          tags: ['Services'],
          summary: 'Get service details by ID (Public)',
          security: publicAccess,
          parameters: [pathParam('id', 'Service UUID')],
          responses: publicResponses,
        },
        put: {
          tags: ['Services'],
          summary: 'Update service (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service UUID')],
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        delete: {
          tags: ['Services'],
          summary: 'Soft-delete service (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service UUID')],
          responses: authResponses,
        },
      },

      // ============================================
      // BOOKINGS (ROLE: CUSTOMER)
      // ============================================
      [p('/bookings')]: {
        post: {
          tags: ['Bookings'],
          summary: 'Create a customer booking (Role: CUSTOMER)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['serviceId', 'bookingDate'],
              properties: {
                serviceId: { type: 'string', format: 'uuid' },
                bookingDate: { type: 'string', example: '2026-12-15' },
                bookingTimeStart: { type: 'string', example: '10:00' },
                registrationCount: { type: 'integer', example: 1 },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/bookings/my')]: {
        get: {
          tags: ['Bookings'],
          summary: 'List authenticated customer bookings (Role: CUSTOMER)',
          security: authLock,
          parameters: [
            queryParam('status', 'Filter by status', {
              type: 'string',
              enum: ['BOOKED', 'USED', 'EXPIRED', 'CANCELLED', 'REJECTED'],
            }),
          ],
          responses: authResponses,
        },
      },
      [p('/bookings/{id}')]: {
        get: {
          tags: ['Bookings'],
          summary: 'Get customer booking detail by ID (Role: CUSTOMER)',
          security: authLock,
          parameters: [pathParam('id', 'Booking UUID')],
          responses: authResponses,
        },
      },
      [p('/bookings/{id}/cancel')]: {
        post: {
          tags: ['Bookings'],
          summary: 'Cancel customer booking (Role: CUSTOMER)',
          security: authLock,
          parameters: [pathParam('id', 'Booking UUID')],
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['reason'],
              properties: {
                reason: { type: 'string', example: 'Unable to attend on the booked date' },
              },
            }),
          },
          responses: authResponses,
        },
      },

      // ============================================
      // QR (ROLE: SP_SUPER_ADMIN / MOBILE_SP)
      // ============================================
      [p('/qr/validate')]: {
        post: {
          tags: ['QR'],
          summary: 'Validate scanned booking QR code (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['qrData'],
              properties: {
                qrData: { type: 'string' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/qr/use')]: {
        post: {
          tags: ['QR'],
          summary: 'Accept and redeem scanned QR booking (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['bookingId'],
              properties: {
                bookingId: { type: 'string', format: 'uuid' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/qr/reject')]: {
        post: {
          tags: ['QR'],
          summary: 'Reject scanned QR booking (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['bookingId', 'reason'],
              properties: {
                bookingId: { type: 'string', format: 'uuid' },
                reason: { type: 'string', example: 'Customer did not meet service criteria' },
              },
            }),
          },
          responses: authResponses,
        },
      },

      // ============================================
      // RATINGS
      // ============================================
      [p('/ratings/booking/{bookingId}')]: {
        get: {
          tags: ['Ratings'],
          summary: 'Get rating for a booking (Auth Required)',
          security: authLock,
          parameters: [pathParam('bookingId', 'Booking UUID')],
          responses: authResponses,
        },
        post: {
          tags: ['Ratings'],
          summary: 'Submit or update booking rating (Auth Required)',
          security: authLock,
          parameters: [pathParam('bookingId', 'Booking UUID')],
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['stars'],
              properties: {
                stars: { type: 'integer', minimum: 1, maximum: 5, example: 5 },
                review: { type: 'string', example: 'Great service experience!' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/ratings/service/{serviceId}')]: {
        get: {
          tags: ['Ratings'],
          summary: 'List public ratings for a service (Public)',
          security: publicAccess,
          parameters: [pathParam('serviceId', 'Service UUID')],
          responses: publicResponses,
        },
      },

      // ============================================
      // UPLOAD (AUTH REQUIRED)
      // ============================================
      [p('/upload')]: {
        post: {
          tags: ['Upload'],
          summary: 'Upload image or video file to S3 (Auth Required)',
          security: authLock,
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' },
                    assetType: {
                      type: 'string',
                      enum: [
                        'user-profile',
                        'staff-profile',
                        'sp-profile',
                        'service-provider-logo',
                        'free-services',
                        'discount-services',
                      ],
                    },
                    spId: { type: 'string' },
                    folder: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: authResponses,
        },
      },

      // ============================================
      // SP PORTAL (ALL AUTH LOCKED)
      // ============================================
      [p('/sp-portal/dashboard')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'Get Service Provider dashboard analytics (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          parameters: [queryParam('spId', 'Optional SP UUID')],
          responses: authResponses,
        },
      },
      [p('/sp-portal/stats')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'Get Service Provider stats (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          responses: authResponses,
        },
      },
      [p('/sp-portal/bookings')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'List Service Provider bookings (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          parameters: [
            queryParam('status', 'Booking status filter'),
            queryParam('serviceType', 'FREE or DISCOUNTED'),
            queryParam('fromDate', 'Start date (YYYY-MM-DD)'),
            queryParam('toDate', 'End date (YYYY-MM-DD)'),
          ],
          responses: authResponses,
        },
      },
      [p('/sp-portal/bookings/{id}/cancel')]: {
        post: {
          tags: ['SP Portal'],
          summary: 'Cancel booking on behalf of Service Provider (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          parameters: [pathParam('id', 'Booking UUID')],
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['reason'],
              properties: { reason: { type: 'string' } },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/profile')]: {
        post: {
          tags: ['SP Portal'],
          summary: 'Create SP profile (Role: SP_SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        get: {
          tags: ['SP Portal'],
          summary: 'Get SP profile (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [queryParam('spId', 'Optional SP UUID (for Super Admin)')],
          responses: authResponses,
        },
        put: {
          tags: ['SP Portal'],
          summary: 'Update SP profile (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        patch: {
          tags: ['SP Portal'],
          summary: 'Partially update SP profile (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/staff')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'List staff accounts under SP (Role: SP_SUPER_ADMIN)',
          security: authLock,
          responses: authResponses,
        },
        post: {
          tags: ['SP Portal'],
          summary: 'Create staff user (Role: SP_SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['name', 'phone', 'password'],
              properties: {
                name: { type: 'string' },
                phone: { type: 'string' },
                password: { type: 'string' },
                email: { type: 'string', format: 'email' },
                profilePic: { type: 'string' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/staff/{userId}')]: {
        put: {
          tags: ['SP Portal'],
          summary: 'Update staff user (Role: SP_SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('userId', 'Staff User UUID')],
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        delete: {
          tags: ['SP Portal'],
          summary: 'Delete staff user (Role: SP_SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('userId', 'Staff User UUID')],
          responses: authResponses,
        },
      },
      [p('/sp-portal/staff/{userId}/password')]: {
        put: {
          tags: ['SP Portal'],
          summary: 'Reset staff password (Role: SP_SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('userId', 'Staff User UUID')],
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['newPassword'],
              properties: { newPassword: { type: 'string' } },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/slots')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'List SP slots & services (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [queryParam('spId', 'Optional SP UUID (for Super Admin)')],
          responses: authResponses,
        },
        post: {
          tags: ['SP Portal'],
          summary: 'Create slot (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        put: {
          tags: ['SP Portal'],
          summary: 'Update slot (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/slots/{id}')]: {
        delete: {
          tags: ['SP Portal'],
          summary: 'Delete slot by ID (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Slot UUID')],
          responses: authResponses,
        },
      },
      [p('/sp-portal/service-approval-requests')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'List my service approval requests (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          responses: authResponses,
        },
      },
      [p('/sp-portal/service-approval-requests/{id}')]: {
        delete: {
          tags: ['SP Portal'],
          summary: 'Cancel my service approval request (Role: SP_SUPER_ADMIN / MOBILE_SP)',
          security: authLock,
          parameters: [pathParam('id', 'Request UUID')],
          responses: authResponses,
        },
      },
      [p('/sp-portal/services')]: {
        get: {
          tags: ['SP Portal'],
          summary: 'List SP services & slots (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [queryParam('spId', 'Optional SP UUID (for Super Admin)')],
          responses: authResponses,
        },
        post: {
          tags: ['SP Portal'],
          summary: 'Create service via SP Portal (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
      },
      [p('/sp-portal/services/{id}')]: {
        put: {
          tags: ['SP Portal'],
          summary: 'Update service via SP Portal (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service UUID')],
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        delete: {
          tags: ['SP Portal'],
          summary: 'Delete service via SP Portal (Role: SP_SUPER_ADMIN / MOBILE_SP / SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service UUID')],
          responses: authResponses,
        },
      },

      // ============================================
      // ADMIN (ALL AUTH LOCKED - ROLE: SUPER_ADMIN)
      // ============================================
      [p('/admin/dashboard')]: {
        get: {
          tags: ['Admin'],
          summary: 'Get Super Admin dashboard metrics (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [
            queryParam('state', 'State filter or ALL'),
            queryParam('cities', 'Comma-separated city filters'),
          ],
          responses: authResponses,
        },
      },
      [p('/admin/demographics')]: {
        get: {
          tags: ['Admin'],
          summary: 'Get customer demographics (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [
            queryParam('state', 'State filter or ALL'),
            queryParam('cities', 'Comma-separated city filters'),
          ],
          responses: authResponses,
        },
      },
      [p('/admin/service-categories')]: {
        get: {
          tags: ['Admin'],
          summary: 'List all service categories (Role: SUPER_ADMIN)',
          security: authLock,
          responses: authResponses,
        },
        post: {
          tags: ['Admin'],
          summary: 'Create or activate a service category (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string', example: 'Electronics' },
                description: { type: 'string', example: 'Mobile & Laptop repair' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/admin/service-categories/{id}')]: {
        delete: {
          tags: ['Admin'],
          summary: 'Delete a service category (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service category ID')],
          responses: authResponses,
        },
      },
      [p('/admin/providers')]: {
        get: {
          tags: ['Admin'],
          summary: 'List all service providers (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [queryParam('search', 'Search providers by name, email, or city')],
          responses: authResponses,
        },
        post: {
          tags: ['Admin'],
          summary: 'Create service provider (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
        put: {
          tags: ['Admin'],
          summary: 'Update service provider (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({ type: 'object', additionalProperties: true }),
          },
          responses: authResponses,
        },
      },
      [p('/admin/providers/{id}')]: {
        delete: {
          tags: ['Admin'],
          summary: 'Delete service provider (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service Provider UUID')],
          responses: authResponses,
        },
      },
      [p('/admin/customers')]: {
        get: {
          tags: ['Admin'],
          summary: 'List all customers (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [queryParam('search', 'Search customer name, phone, or city')],
          responses: authResponses,
        },
      },
      [p('/admin/booking-report')]: {
        get: {
          tags: ['Admin'],
          summary: 'Get bookings report across providers (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [
            queryParam('providerId', 'Filter by provider ID or all'),
            queryParam('fromDate', 'Start date (YYYY-MM-DD)'),
            queryParam('toDate', 'End date (YYYY-MM-DD)'),
            queryParam('date', 'Single date (YYYY-MM-DD)'),
            queryParam('dateType', 'bookingDate or createdAt'),
            queryParam('status', 'Booking status filter'),
          ],
          responses: authResponses,
        },
      },
      [p('/admin/revenue')]: {
        get: {
          tags: ['Admin'],
          summary: 'Get revenue & subscriptions overview (Role: SUPER_ADMIN)',
          security: authLock,
          responses: authResponses,
        },
        post: {
          tags: ['Admin'],
          summary: 'Create provider subscription (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['spId', 'startDate', 'endDate'],
              properties: {
                spId: { type: 'string', format: 'uuid' },
                startDate: { type: 'string', example: '2026-12-01' },
                endDate: { type: 'string', example: '2027-12-01' },
              },
            }),
          },
          responses: authResponses,
        },
        put: {
          tags: ['Admin'],
          summary: 'Update subscription (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['subscriptionId'],
              properties: {
                subscriptionId: { type: 'string', format: 'uuid' },
                startDate: { type: 'string' },
                endDate: { type: 'string' },
                isActive: { type: 'boolean' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/admin/expiry')]: {
        get: {
          tags: ['Admin'],
          summary: 'Get subscription expiry tracking list (Role: SUPER_ADMIN)',
          security: authLock,
          responses: authResponses,
        },
      },
      [p('/admin/expiry/send-reminders')]: {
        post: {
          tags: ['Admin'],
          summary: 'Send subscription expiry email reminders (Role: SUPER_ADMIN)',
          security: authLock,
          requestBody: {
            required: false,
            content: jsonContent({
              type: 'object',
              properties: {
                spId: { type: 'string', format: 'uuid' },
                target: { type: 'string', example: 'all' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/admin/service-approval-requests')]: {
        get: {
          tags: ['Admin'],
          summary: 'List pending service approval requests (Role: SUPER_ADMIN)',
          security: authLock,
          responses: authResponses,
        },
      },
      [p('/admin/service-approval-requests/{id}')]: {
        patch: {
          tags: ['Admin'],
          summary: 'Approve or reject service approval request (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Approval Request UUID')],
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['status'],
              properties: {
                status: { type: 'string', enum: ['APPROVED', 'REJECTED'] },
                rejectionReason: { type: 'string' },
              },
            }),
          },
          responses: authResponses,
        },
      },
      [p('/admin/services/{id}')]: {
        delete: {
          tags: ['Admin'],
          summary: 'Delete service by ID (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [pathParam('id', 'Service UUID')],
          responses: authResponses,
        },
      },
      [p('/admin/logs')]: {
        get: {
          tags: ['Admin'],
          summary: 'Fetch recent backend logs (Role: SUPER_ADMIN)',
          security: authLock,
          parameters: [
            queryParam('limit', 'Maximum log entries', { type: 'integer', default: 200 }),
            queryParam('level', 'Log level filter', { type: 'string', enum: ['INFO', 'WARN', 'ERROR'] }),
          ],
          responses: authResponses,
        },
      },
    },
  };
}
