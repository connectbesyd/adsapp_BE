import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';

export const shopSuspended = () =>
  new AppError(
    ErrorCode.SHOP_SUSPENDED,
    'Your shop is suspended. Contact support to appeal.',
    HttpStatus.FORBIDDEN,
  );

export const shopExists = () =>
  new AppError(
    ErrorCode.SHOP_ALREADY_EXISTS,
    'You already have a shop. Each owner can have one shop.',
    HttpStatus.CONFLICT,
  );

export const categoryInvalid = () =>
  new AppError(
    ErrorCode.CATEGORY_INVALID,
    'Pick a category from the list.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'categoryId' },
  );

export const outsideServiceArea = () =>
  new AppError(
    ErrorCode.OUTSIDE_SERVICE_AREA,
    "Adsapp isn't available at this location yet. Check the pin on the map.",
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'location' },
  );
