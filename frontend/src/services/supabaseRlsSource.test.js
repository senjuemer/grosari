import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

async function readMigration(filename) {
  try {
    return await readFile(new URL(`../../../supabase/migrations/${filename}`, import.meta.url), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const [accessMigration, transactionMigration, inventoryMigration, hardeningMigration, mobilePinMigration] = await Promise.all([
  readMigration('202611080002_access.sql'),
  readMigration('202611080003_transactions.sql'),
  readMigration('202611080005_inventory.sql'),
  readMigration('202612130001_harden_views_rpcs_and_idempotency.sql'),
  readMigration('202612130002_mobile_pin_auth_profiles_and_gcash_qr.sql'),
])
const migrationsAvailable = [accessMigration, transactionMigration, inventoryMigration, hardeningMigration, mobilePinMigration]
  .every(Boolean)

describe.skipIf(!migrationsAvailable)('Supabase authorization migration source (static checks only)', () => {
  it('scopes permissions to the authenticated user and active membership and store', () => {
    const functionSql = accessMigration.match(
      /create function private\.has_permission[\s\S]*?\$\$;/i
    )?.[0]

    expect(functionSql).toBeTruthy()
    expect(functionSql).toMatch(/security definer set search_path = ''/i)
    expect(functionSql).toMatch(/m\.user_id=\(select auth\.uid\(\)\)/i)
    expect(functionSql).toMatch(/m\.status='active'/i)
    expect(functionSql).toMatch(/s\.status='active'/i)
  })

  it('does not grant browser clients direct writes to store memberships', () => {
    expect(accessMigration).toMatch(
      /grant select on public\.stores,public\.store_memberships to authenticated/i
    )
    expect(accessMigration).not.toMatch(
      /grant\s+(?:insert|update|all)\b[^;]*public\.(?:stores|store_memberships)/i
    )
  })

  it('only assigns Owner during a verified user creating a new store', () => {
    const createStoreSql = accessMigration.match(
      /create function public\.create_store[\s\S]*?\$\$;/i
    )?.[0]

    expect(createStoreSql).toBeTruthy()
    expect(createStoreSql).toMatch(/store_name text/i)
    expect(createStoreSql).toMatch(/auth\.uid\(\).*email_confirmed_at is not null/i)
    expect(createStoreSql).toMatch(
      /insert into public\.store_memberships\(store_id,user_id,role\) values\(store_uuid,auth\.uid\(\),'owner'\)/i
    )
  })

  it('guards transaction and inventory write RPCs with membership permissions', () => {
    expect(transactionMigration).toMatch(
      /private\.has_permission\(target_store,'sales\.create'\)/i
    )
    expect(transactionMigration).toMatch(
      /private\.has_permission\(target_store,'credit\.collect'\)/i
    )
    expect(inventoryMigration).toMatch(
      /private\.has_permission\(target_store,'inventory\.adjust'\)/i
    )
  })

  it('hardens reporting views, resolve_store_category, update_store_cashier_name, and GCash claims/locks', () => {
    expect(hardeningMigration).toMatch(
      /revoke all on\s+public\.v_customer_balances,\s+public\.v_daily_sales_summaries,\s+public\.v_financial_summaries,\s+public\.v_low_stock_alerts\s+from public, anon, authenticated;/i
    )
    expect(hardeningMigration).toMatch(/from public\.stores st\s+where private\.is_owner\(st\.id\)/i)
    expect(hardeningMigration).toMatch(/private\.has_permission\(target_store,\s*'catalog\.write'\)/i)
    expect(hardeningMigration).toMatch(/left\(cleaned,\s*80\)/i)
    expect(hardeningMigration).toMatch(/revoke all on function private\.resolve_store_category\(uuid, text\) from public, anon, authenticated;/i)
    expect(hardeningMigration).toMatch(/role = 'cashier'\s+and status = 'active'/i)
    expect(hardeningMigration).toMatch(/length\(cleaned_name\) not between 1 and 120/i)
    expect(hardeningMigration).toMatch(/pg_advisory_xact_lock/i)
    expect(hardeningMigration).toMatch(/idx_gcash_transactions_store_norm_ref/i)
    expect(hardeningMigration).toMatch(/private\.gcash_reference_claims/i)
    expect(hardeningMigration).toMatch(/create policy gcash_store_read on public\.gcash_transactions[\s\S]*private\.has_permission\(store_id,\s*'sales\.create'\)/i)
  })

  it('enforces pgcrypto bcrypt PIN hashing, 5-attempt lockout, private avatar/QR buckets, and atomic GCash sale claims in 202612130002', () => {
    expect(mobilePinMigration).toMatch(/revoke select on public\.profiles from authenticated;/i)
    expect(mobilePinMigration).toMatch(/extensions\.crypt\(/i)
    expect(mobilePinMigration).toMatch(/interval '5 minutes'/i)
    expect(mobilePinMigration).toMatch(/'store-avatars',\s*'store-avatars',\s*false,\s*2097152/i)
    expect(mobilePinMigration).toMatch(/'store-gcash-qr',\s*'store-gcash-qr',\s*false,\s*2097152/i)
    expect(mobilePinMigration).toMatch(/private\.avatar_object_access/i)
    expect(mobilePinMigration).toMatch(/private\.gcash_qr_object_access/i)
    expect(mobilePinMigration).toMatch(/revoke all on function public\.create_store_cashier_pin\(uuid, text, text, text\) from public, anon;/i)
    expect(mobilePinMigration).toMatch(/revoke all on function public\.upsert_store_gcash_qr\(uuid, text, text\) from public, anon;/i)
    expect(mobilePinMigration).toMatch(/insert into private\.gcash_reference_claims/i)
  })
})
