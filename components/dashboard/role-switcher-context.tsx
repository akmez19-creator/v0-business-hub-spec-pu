'use client'

import React, { createContext, useContext, useState, useEffect } from 'react'
import type { UserRole } from '@/lib/types'

interface RoleSwitcherContextType {
  viewAsRole: UserRole | null
  setViewAsRole: (role: UserRole | null) => void
  isViewingAs: boolean
  actualRole: UserRole
}

const RoleSwitcherContext = createContext<RoleSwitcherContextType | undefined>(undefined)

export function RoleSwitcherProvider({ 
  children, 
  actualRole 
}: { 
  children: React.ReactNode
  actualRole: UserRole 
}) {
  const [viewAsRole, setViewAsRole] = useState<UserRole | null>(null)

  // Legacy menu preview is not account impersonation. Never restore it across
  // a reload/account switch, especially into a non-admin session.
  useEffect(() => {
    try { sessionStorage.removeItem('viewAsRole') } catch { /* Optional browser storage. */ }
  }, [])
  const safeViewAsRole = actualRole === 'admin' ? viewAsRole : null

  return (
    <RoleSwitcherContext.Provider 
      value={{ 
        viewAsRole: safeViewAsRole,
        setViewAsRole: role => setViewAsRole(actualRole === 'admin' ? role : null),
        isViewingAs: safeViewAsRole !== null,
        actualRole
      }}
    >
      {children}
    </RoleSwitcherContext.Provider>
  )
}

export function useRoleSwitcher() {
  const context = useContext(RoleSwitcherContext)
  if (context === undefined) {
    throw new Error('useRoleSwitcher must be used within a RoleSwitcherProvider')
  }
  return context
}

// Helper hook to get the effective role (viewed role or actual role)
export function useEffectiveRole() {
  const context = useContext(RoleSwitcherContext)
  if (context === undefined) {
    throw new Error('useEffectiveRole must be used within a RoleSwitcherProvider')
  }
  return context.viewAsRole || context.actualRole
}
