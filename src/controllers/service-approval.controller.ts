import { NextFunction, Response } from 'express';
import { Prisma, ServiceApprovalStatus, ServiceType } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AuthRequest } from '../middlewares/auth.middleware';
import {
  AppError,
  normalizeSecondaryContact,
  normalizeServiceName,
} from '../utils/helpers';

export const listMyRequests = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user?.serviceProviderId;
    if (!spId) throw new AppError('Service provider profile not found', 400);
    const requests = await prisma.serviceApprovalRequest.findMany({
      where: { serviceProviderId: spId }, orderBy: { submittedAt: 'desc' }, take: 20,
    });
    res.json({ success: true, requests });
  } catch (error) { next(error); }
};

export const cancelMyRequest = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const spId = req.user?.serviceProviderId;
    if (!spId) throw new AppError('Service provider profile not found', 400);

    const { id } = req.params;
    if (!id) throw new AppError('Request ID is required', 400);

    const request = await prisma.serviceApprovalRequest.findFirst({
      where: { id, serviceProviderId: spId, status: 'PENDING' },
    });
    if (!request) {
      throw new AppError('Pending request not found or already processed', 404);
    }

    await prisma.serviceApprovalRequest.delete({ where: { id } });

    res.json({ success: true, message: 'Service request cancelled successfully' });
  } catch (error) { next(error); }
};

export const listPendingRequests = async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const requests = await prisma.serviceApprovalRequest.findMany({
      where: { status: 'PENDING' }, orderBy: { submittedAt: 'asc' },
    });
    const providers = await prisma.serviceProviderProfile.findMany({
      where: { id: { in: [...new Set(requests.map(r => r.serviceProviderId))] } },
      select: { id: true, businessName: true },
    });
    const names = new Map(providers.map(p => [p.id, p.businessName]));
    const serviceIds = [...new Set(requests.map(r => r.serviceId).filter((id): id is string => Boolean(id)))];
    const services = serviceIds.length ? await prisma.service.findMany({
      where: { id: { in: serviceIds } },
      include: { media: { orderBy: { order: 'asc' } } },
    }) : [];
    const currentVersions = new Map(services.map(service => [service.id, service]));
    res.json({ success: true, requests: requests.map(r => ({
      ...r,
      serviceProviderName: names.get(r.serviceProviderId) || 'Service Provider',
      currentService: r.serviceId ? currentVersions.get(r.serviceId) || null : null,
    })) });
  } catch (error) { next(error); }
};

export const reviewRequest = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { decision, reviewComment } = req.body as { decision?: string; reviewComment?: string };
    if (decision !== 'APPROVED' && decision !== 'REJECTED') throw new AppError('Decision must be APPROVED or REJECTED', 400);
    const request = await prisma.serviceApprovalRequest.findUnique({ where: { id } });
    if (!request || request.status !== 'PENDING') throw new AppError('Pending approval request not found', 404);
    const payload = request.payload as Record<string, any>;
    const result = await prisma.$transaction(async tx => {
      if (decision === 'REJECTED') {
        return tx.serviceApprovalRequest.updateMany({
          where: { id, status: 'PENDING' },
          data: { status: 'REJECTED', reviewComment: reviewComment?.trim() || null, reviewedById: req.user!.id, reviewedAt: new Date() },
        });
      }
      const { media, ...fields } = payload;
      let serviceId = request.serviceId;
      const hasServiceName = Object.prototype.hasOwnProperty.call(fields, 'serviceName');
      const hasSecondaryContact = Object.prototype.hasOwnProperty.call(fields, 'secondaryContact');
      const commonServiceFields = {
        serviceType: fields.serviceType as ServiceType,
        serviceDetail: fields.serviceDetail,
        contactNumber: fields.contactNumber,
        address: fields.address,
        city: fields.city,
        latitude: Number(fields.latitude),
        longitude: Number(fields.longitude),
        specialInstructions: fields.specialInstructions || null,
        termsAndConditions: fields.termsAndConditions || null,
        actualPrice: fields.serviceType === 'FREE' ? null : (fields.actualPrice ?? null),
        discountedPrice: fields.serviceType === 'FREE' ? null : (fields.discountedPrice ?? null),
        discountPercentage: fields.discountPercentage ?? null,
        parentId: fields.serviceType === 'FREE' ? (fields.parentId || null) : null,
        startDate: fields.startDate ? new Date(fields.startDate) : null,
        endDate: fields.endDate ? new Date(fields.endDate) : null,
        isActive: true,
        isDeleted: false,
      };
      if (serviceId) {
        const updateData: Prisma.ServiceUncheckedUpdateInput = {
          ...commonServiceFields,
          ...(hasServiceName ? { serviceName: normalizeServiceName(fields.serviceName) } : {}),
          ...(hasSecondaryContact ? { secondaryContact: normalizeSecondaryContact(fields.secondaryContact) } : {}),
        };
        await tx.service.update({ where: { id: serviceId }, data: updateData });
      } else {
        const createData: Prisma.ServiceUncheckedCreateInput = {
          serviceProviderId: request.serviceProviderId,
          ...commonServiceFields,
          serviceName: normalizeServiceName(fields.serviceName),
          secondaryContact: normalizeSecondaryContact(fields.secondaryContact),
        };
        const created = await tx.service.create({ data: createData });
        serviceId = created.id;
      }
      if (Array.isArray(media)) {
        await tx.serviceMedia.deleteMany({ where: { serviceId } });
        if (media.length) await tx.serviceMedia.createMany({ data: media.map((item: any, index: number) => ({
          serviceId: serviceId!, mediaType: item.mediaType === 'VIDEO' ? 'VIDEO' : 'PHOTO',
          mediaUrl: item.mediaUrl, thumbnailUrl: item.thumbnailUrl || null, order: item.order ?? index,
        })) });
      }
      const updated = await tx.serviceApprovalRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'APPROVED', reviewComment: reviewComment?.trim() || null, reviewedById: req.user!.id, reviewedAt: new Date(), serviceId },
      });
      if (!updated.count) throw new AppError('This request has already been reviewed', 409);
      return updated;
    });
    if ('count' in result && !result.count) throw new AppError('This request has already been reviewed', 409);
    res.json({ success: true, message: decision === 'APPROVED' ? 'Service approved and released to the app' : 'Service request rejected' });
  } catch (error) { next(error); }
};

export const submitRequest = async (req: AuthRequest, serviceId: string | null, payload: Record<string, unknown>, res: Response) => {
  const spId = req.user?.serviceProviderId;
  if (!spId) throw new AppError('Service provider profile not found', 400);
  const pending = await prisma.serviceApprovalRequest.findFirst({ where: { serviceProviderId: spId, serviceId, status: 'PENDING' } });
  const request = pending
    ? await prisma.serviceApprovalRequest.update({ where: { id: pending.id }, data: { payload: payload as Prisma.InputJsonValue, requestType: serviceId ? 'UPDATE' : 'CREATE', submittedAt: new Date() } })
    : await prisma.serviceApprovalRequest.create({ data: { serviceProviderId: spId, submittedById: req.user!.id, serviceId, requestType: serviceId ? 'UPDATE' : 'CREATE', payload: payload as Prisma.InputJsonValue } });
  res.status(202).json({ success: true, message: 'Approval request sent to Super Admin', data: { approvalRequest: request } });
};
