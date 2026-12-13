import {
  readCachedStoreProfileSync,
  resolveCashierDisplayName,
} from '../services/storeProfile'

export function getReceiptIdentity(user, storeProfileOverride = null) {
  const profile = storeProfileOverride || readCachedStoreProfileSync(user)

  return {
    cashier: {
      id: user.id,
      name: resolveCashierDisplayName({
        actorId: user.id,
        user,
        storeId: user.storeId,
      }),
    },
    store: {
      id: user.storeId,
      name: profile.storeName || user.storeName || '',
      ownerName: profile.owner || '',
      contact: profile.contact || '',
      address: profile.address || '',
      message: profile.receiptMessage || 'Maraming salamat po!',
      receiptMessage: profile.receiptMessage || 'Maraming salamat po!',
      timezone: profile.timezone || 'Asia/Manila',
    },
  }
}
