-- Area banners (U-04, A-11c): the owner is told when a manager approves, rejects, pauses, restores or removes a banner.
ALTER TYPE "notification_type" ADD VALUE 'banner_update';
