'use client'

import { useRoleSwitcher } from './role-switcher-context'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { ROLE_LABELS, type UserRole } from '@/lib/types'
import { 
  Eye, 
  EyeOff,
  Shield, 
  UserCog, 
  Megaphone, 
  Building2, 
  Bike,
  Store,
  Briefcase,
  Check,
  type LucideIcon,
} from 'lucide-react'

const ROLE_ICONS: Record<UserRole, LucideIcon> = {
  admin: Shield,
  manager: UserCog,
  marketing_agent: Megaphone,
  marketing_back_office: Briefcase,
  marketing_front_office: Megaphone,
  storekeeper: Store,
  supplier: Building2,
  contractor: Building2,
  rider: Bike,
}

// Display metadata does not expand the roles available for admin preview.
const PREVIEW_ROLES: UserRole[] = ['admin', 'manager', 'marketing_agent', 'contractor', 'rider']

export function RoleSwitcher() {
  const { viewAsRole, setViewAsRole, isViewingAs, actualRole } = useRoleSwitcher()

  // Only show for admins
  if (actualRole !== 'admin') {
    return null
  }

  const currentViewRole = viewAsRole || actualRole
  const CurrentIcon = ROLE_ICONS[currentViewRole]

  return (
    <div className="flex items-center gap-2">
      {isViewingAs && (
        <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300 animate-pulse">
          <Eye className="w-3 h-3 mr-1" />
          Viewing as {ROLE_LABELS[currentViewRole]}
        </Badge>
      )}
      
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button 
            variant="outline" 
            size="sm" 
            className={isViewingAs ? 'border-amber-400 bg-amber-50' : ''}
          >
            <CurrentIcon className="w-4 h-4 mr-2" />
            <span className="hidden sm:inline">View As</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="flex items-center gap-2">
            <Eye className="w-4 h-4" />
            Test Role Interface
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          
          {PREVIEW_ROLES.map((role) => {
            const Icon = ROLE_ICONS[role]
            const isSelected = currentViewRole === role
            const isActual = role === actualRole
            
            return (
              <DropdownMenuItem 
                key={role}
                onClick={() => setViewAsRole(role === actualRole ? null : role)}
                className="flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  <Icon className="w-4 h-4" />
                  {ROLE_LABELS[role]}
                  {isActual && (
                    <Badge variant="secondary" className="text-xs px-1 py-0">
                      You
                    </Badge>
                  )}
                </span>
                {isSelected && <Check className="w-4 h-4 text-primary" />}
              </DropdownMenuItem>
            )
          })}
          
          {isViewingAs && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem 
                onClick={() => setViewAsRole(null)}
                className="text-amber-600 focus:text-amber-600"
              >
                <EyeOff className="w-4 h-4 mr-2" />
                Exit View Mode
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
