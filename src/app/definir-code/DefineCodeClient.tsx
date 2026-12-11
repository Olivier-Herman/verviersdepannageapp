'use client'
// src/app/definir-code/DefineCodeClient.tsx
//
// Page « Mon code » (lien de la notification de rappel et du profil). Même écran que celui imposé à
// l'ouverture de l'app (components/obligations/ChoisirCode, Olivier 11/12/2026).

import AppShell from '@/components/layout/AppShell'
import ChoisirCode from '@/components/obligations/ChoisirCode'

export default function DefineCodeClient({
  userName, userRole, userModules, hasPin,
}: { userName: string; userRole: string; userModules: string[]; hasPin: boolean }) {
  return (
    <AppShell title="Mon code" userRole={userRole} userName={userName} userModules={userModules}>
      <div className="max-w-md mx-auto px-4 py-8">
        <ChoisirCode changer={hasPin} />
      </div>
    </AppShell>
  )
}
