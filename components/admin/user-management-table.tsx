'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { approveUser, revokeUser, updateUserRole, deleteUser, assignRiderToContractor, linkUserToRider, setupContractorAccount, unlinkUserFromRider, unlinkUserFromContractor, getUnlinkedRiders, getUnlinkedContractors, resetUserPassword, createUser, updateUserProfile } from '@/lib/admin-actions'
import { Label } from '@/components/ui/label'
import type { Profile, UserRole } from '@/lib/types'
import { ROLE_LABELS } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { MoreHorizontal, Check, X, Trash2, Search, Link2, Unlink, KeyRound, Eye, EyeOff, Copy, UserPlus, Pencil } from 'lucide-react'

interface Props {
  users: Profile[]
  contractors: Profile[]
  currentUserId: string
}

interface UnlinkedRider {
  id: string
  name: string
  phone: string | null
}

interface UnlinkedContractor {
  id: string
  name: string
  phone: string | null
  email: string | null
  is_active: boolean
}

const NEW_CONTRACTOR = 'new'
const incompleteContractor = (user: Profile) =>
  user.role === 'contractor' && (!user.contractor_id || !user.rider_id)

export function UserManagementTable({ users, contractors, currentUserId }: Props) {
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [selectedUser, setSelectedUser] = useState<Profile | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [unlinkedRiders, setUnlinkedRiders] = useState<UnlinkedRider[]>([])
  const [unlinkedContractors, setUnlinkedContractors] = useState<UnlinkedContractor[]>([])
  const [selectedLinkId, setSelectedLinkId] = useState<string>('')
  const [linkError, setLinkError] = useState('')
  const [contractorList, setContractorList] = useState<'loading' | 'failed' | 'ready'>('ready')
  const selectedContractor = unlinkedContractors.find(c => c.id === selectedLinkId)
  const contractorDialog = selectedUser?.role === 'contractor'
  const repair = contractorDialog && !!selectedUser.contractor_id
  const fresh = contractorDialog && selectedLinkId === NEW_CONTRACTOR
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false)
  const [passwordUser, setPasswordUser] = useState<Profile | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({})
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [editUser, setEditUser] = useState<Profile | null>(null)
  const [editFormData, setEditFormData] = useState({ name: '', email: '', phone: '' })
  const [newUser, setNewUser] = useState({ email: '', password: '', name: '', role: 'marketing_agent' as UserRole, phone: '' })
  const router = useRouter()

  useEffect(() => {
    getUnlinkedRiders().then(result => {
      if (result.riders) setUnlinkedRiders(result.riders)
    })
  }, [])

  // Refresh when linking, since another admin may have claimed a record.
  useEffect(() => {
    if (!linkDialogOpen || !contractorDialog) return
    let current = true
    getUnlinkedContractors().then(result => {
      if (!current) return
      if (result.error) {
        setLinkError(result.error)
        setContractorList('failed')
      } else {
        setUnlinkedContractors(result.contractors)
        setContractorList('ready')
      }
    }).catch(() => {
      if (current) {
        setLinkError('Could not load contractor records. Reopen the dialog to try again.')
        setContractorList('failed')
      }
    })
    return () => { current = false }
  }, [linkDialogOpen, contractorDialog])

  const filteredUsers = users.filter(user => {
    const matchesSearch = 
      user.name?.toLowerCase().includes(search.toLowerCase()) ||
      user.email.toLowerCase().includes(search.toLowerCase())
    
    const matchesRole = roleFilter === 'all' || user.role === roleFilter
    const matchesStatus = 
      statusFilter === 'all' || 
      (statusFilter === 'approved' && user.approved) ||
      (statusFilter === 'pending' && !user.approved)
    
    return matchesSearch && matchesRole && matchesStatus
  })

  const pendingCount = users.filter(u => !u.approved).length
  const approvedCount = users.filter(u => u.approved).length
  const unlinkedRiderUsers = users.filter(u => u.role === 'rider' && !u.rider_id).length
  const unlinkedContractorUsers = users.filter(incompleteContractor).length

  async function handleApprove(userId: string) {
    setLoading(userId)
    const result = await approveUser(userId)
    if (result.error) alert(result.error)
    else if ('warning' in result && result.warning) alert(String(result.warning))
    setLoading(null)
    router.refresh()
  }

  async function handleRevoke(userId: string) {
    setLoading(userId)
    await revokeUser(userId)
    setLoading(null)
    router.refresh()
  }

  async function handleRoleChange(userId: string, role: UserRole) {
    setLoading(userId)
    const result = await updateUserRole(userId, role)
    if (result.error) alert(result.error)
    setLoading(null)
    router.refresh()
  }

  async function handleContractorAssignment(riderId: string, contractorId: string) {
    setLoading(riderId)
    await assignRiderToContractor(riderId, contractorId === 'none' ? null : contractorId)
    setLoading(null)
    router.refresh()
  }

  async function handleDelete() {
    if (!selectedUser) return
    setLoading(selectedUser.id)
    await deleteUser(selectedUser.id)
    setDeleteDialogOpen(false)
    setSelectedUser(null)
    setLoading(null)
    router.refresh()
  }

  async function handleLinkUser() {
    if (!selectedUser || !selectedLinkId || loading === selectedUser.id) return
    if (contractorDialog && contractorList !== 'ready') return
    if (contractorDialog && !fresh) {
      if (!selectedContractor) return
      const action = selectedContractor.is_active === false ? 'Reactivate and link' : 'Link'
      if (!window.confirm(`${action} ${selectedContractor.name} to ${selectedUser.email}? An approved login can see this contractor’s existing deliveries and earnings.`)) return
    }
    setLoading(selectedUser.id)
    setLinkError('')
    try {
      if (selectedUser.role === 'rider') {
        const result = await linkUserToRider(selectedUser.id, selectedLinkId)
        if (result.error) {
          alert(`Failed to link: ${result.error}`)
        } else if (result.success) {
          setUnlinkedRiders(prev => prev.filter(r => r.id !== selectedLinkId))
        }
      } else if (contractorDialog) {
        const result = await setupContractorAccount(selectedUser.id, fresh
          ? { type: 'new' }
          : { type: 'existing', contractorId: selectedLinkId, reactivate: selectedContractor?.is_active === false })
        if (!('success' in result) || !result.success) {
          setLinkError(result.error || 'Could not confirm the link. Refresh and check this account.')
          return
        }
        if (!selectedUser.approved) alert('Contractor linked. Use Approve User when you are ready to grant access.')
      }
    } catch {
      setLinkError('Could not confirm the link. Refresh and check this account before retrying.')
      return
    } finally {
      setLoading(null)
    }

    setLinkDialogOpen(false)
    setSelectedUser(null)
    setSelectedLinkId('')
    router.refresh()
  }

  async function handleResetPassword() {
    if (!passwordUser || !newPassword.trim()) return
    setLoading(passwordUser.id)
    const result = await resetUserPassword(passwordUser.id, newPassword.trim())
    if (result.error) {
      alert(`Failed: ${result.error}`)
    }
    setPasswordDialogOpen(false)
    setPasswordUser(null)
    setNewPassword('')
    setLoading(null)
    router.refresh()
  }

  function openPasswordDialog(user: Profile) {
    setPasswordUser(user)
    setNewPassword('')
    setPasswordDialogOpen(true)
  }

  async function handleCreateUser() {
    if (!newUser.email || !newUser.password || !newUser.name) return
    setLoading('create')
    const result = await createUser({
      email: newUser.email,
      password: newUser.password,
      name: newUser.name,
      role: newUser.role,
      phone: newUser.phone || undefined,
      approved: true,
    })
    if (result.error) {
      alert(`Failed: ${result.error}`)
    }
    if ('needsLink' in result && result.needsLink) {
      const reason = 'warning' in result && result.warning ? `\n${result.warning}` : ''
      alert(`Login created and pending approval. In Users, choose “Finish contractor setup” for this account.${reason}`)
    }
    setCreateDialogOpen(false)
    setNewUser({ email: '', password: '', name: '', role: 'marketing_agent', phone: '' })
    setLoading(null)
    router.refresh()
  }

  function togglePasswordVisibility(userId: string) {
    setShowPasswords(prev => ({ ...prev, [userId]: !prev[userId] }))
  }

  function openEditDialog(user: Profile) {
    setEditUser(user)
    setEditFormData({
      name: user.name || '',
      email: user.email || '',
      phone: user.phone || '',
    })
    setEditDialogOpen(true)
  }

  async function handleUpdateUser() {
    if (!editUser) return
    setLoading(editUser.id)
    const result = await updateUserProfile(editUser.id, editFormData)
    if (result.error) {
      alert(`Failed: ${result.error}`)
    }
    setEditDialogOpen(false)
    setEditUser(null)
    setLoading(null)
    router.refresh()
  }

  function openLinkDialog(user: Profile) {
    setSelectedUser(user)
    setLinkError('')
    setUnlinkedContractors([])
    setContractorList(user.role === 'contractor' ? 'loading' : 'ready')
    setSelectedLinkId('')
    setLinkDialogOpen(true)
  }

  async function handleUnlink(user: Profile) {
    setLoading(user.id)
    
    if (user.role === 'rider' && user.rider_id) {
      await unlinkUserFromRider(user.id)
    } else if (user.role === 'contractor' && user.contractor_id) {
      await unlinkUserFromContractor(user.id)
    }
    
    const ridersResult = await getUnlinkedRiders()
    if (ridersResult.riders) setUnlinkedRiders(ridersResult.riders)
    
    setLoading(null)
    router.refresh()
  }

  function isLinked(user: Profile): boolean {
    if (user.role === 'rider' && user.rider_id) return true
    if (user.role === 'contractor' && !incompleteContractor(user)) return true
    return false
  }

  // Check if user needs linking
  function needsLinking(user: Profile): boolean {
    if (user.role === 'rider' && !user.rider_id) return true
    return incompleteContractor(user)
  }

  // Get linked status badge
  function getLinkedBadge(user: Profile) {
    if (user.role === 'rider') {
      if (user.rider_id) {
        return <Badge variant="outline" className="bg-success/10 text-success border-success/30"><Link2 className="w-3 h-3 mr-1" />Linked</Badge>
      }
      return <Badge variant="outline" className="bg-warning/10 text-warning border-warning/30"><Unlink className="w-3 h-3 mr-1" />Not Linked</Badge>
    }
    if (user.role === 'contractor') {
      if (!incompleteContractor(user)) {
        return <Badge variant="outline" className="bg-success/10 text-success border-success/30"><Link2 className="w-3 h-3 mr-1" />Linked</Badge>
      }
      return <Badge variant="outline" className="bg-warning/10 text-warning border-warning/30"><Unlink className="w-3 h-3 mr-1" />Not Linked</Badge>
    }
    return null
  }

  return (
    <div className="space-y-4">
      {/* Stats */}
      <div className="grid gap-4 md:grid-cols-5">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total Users
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{users.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Pending Approval
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-warning">{pendingCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Approved
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-success">{approvedCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Unlinked Riders
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-orange-500">{unlinkedRiderUsers}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Unlinked Contractors
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-orange-500">{unlinkedContractorUsers}</div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder="Search users..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Button onClick={() => setCreateDialogOpen(true)} className="gap-2">
          <UserPlus className="w-4 h-4" />
          Create User
        </Button>
        <Select value={roleFilter} onValueChange={setRoleFilter}>
          <SelectTrigger className="w-full sm:w-[150px]">
            <SelectValue placeholder="Role" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Roles</SelectItem>
            {Object.entries(ROLE_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>{label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-full sm:w-[150px]">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <div className="rounded-md border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Password</TableHead>
              <TableHead>Linked Status</TableHead>
              <TableHead>Contractor</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead className="w-[50px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredUsers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center py-8 text-muted-foreground">
                  No users found
                </TableCell>
              </TableRow>
            ) : (
              filteredUsers.map((user) => (
                <TableRow key={user.id} className={needsLinking(user) ? 'bg-warning/5' : ''}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary/10 text-primary font-medium text-sm">
                        {user.name?.charAt(0).toUpperCase() || user.email.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <p className="font-medium">{user.name || 'No name'}</p>
                        <p className="text-sm text-muted-foreground">{user.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Select 
                      value={user.role} 
                      onValueChange={(v) => handleRoleChange(user.id, v as UserRole)}
                      disabled={user.id === currentUserId || loading === user.id}
                    >
                      <SelectTrigger className="w-[140px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(ROLE_LABELS).map(([value, label]) => (
                          <SelectItem key={value} value={value}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell>
                    {user.password_plain ? (
                      <div className="flex items-center gap-1">
                        <code className="text-xs font-mono bg-muted px-1.5 py-0.5 rounded">
                          {showPasswords[user.id] ? user.password_plain : '********'}
                        </code>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => togglePasswordVisibility(user.id)}
                        >
                          {showPasswords[user.id] ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => {
                            navigator.clipboard.writeText(user.password_plain!)
                          }}
                        >
                          <Copy className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => openPasswordDialog(user)}
                      >
                        <KeyRound className="w-3 h-3 mr-1" />
                        Set
                      </Button>
                    )}
                  </TableCell>
                  <TableCell>
                    {getLinkedBadge(user)}
                  </TableCell>
                  <TableCell>
                    {user.role === 'rider' ? (
                      <Select
                        value={user.contractor_id || 'none'}
                        onValueChange={(v) => handleContractorAssignment(user.id, v)}
                        disabled={loading === user.id}
                      >
                        <SelectTrigger className="w-[140px]">
                          <SelectValue placeholder="Assign..." />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Independent</SelectItem>
                          {contractors.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.name || c.email}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={user.approved ? 'default' : 'secondary'}>
                      {user.approved ? 'Approved' : 'Pending'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {new Date(user.created_at).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" disabled={loading === user.id}>
                          <MoreHorizontal className="w-4 h-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>Actions</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => openEditDialog(user)}>
                          <Pencil className="w-4 h-4 mr-2" />
                          Edit User
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {user.approved ? (
                          <DropdownMenuItem onClick={() => handleRevoke(user.id)}>
                            <X className="w-4 h-4 mr-2" />
                            Revoke Access
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onClick={() => handleApprove(user.id)}>
                            <Check className="w-4 h-4 mr-2" />
                            Approve User
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => openPasswordDialog(user)}>
                            <KeyRound className="w-4 h-4 mr-2" />
                            {user.password_plain ? 'Reset Password' : 'Set Password'}
                          </DropdownMenuItem>
                        {needsLinking(user) && (
                          <DropdownMenuItem onClick={() => openLinkDialog(user)}>
                            <Link2 className="w-4 h-4 mr-2" />
                            {user.role === 'rider' ? 'Link to Rider Record' : 'Finish contractor setup'}
                          </DropdownMenuItem>
                        )}
                        {isLinked(user) && (
                          <DropdownMenuItem onClick={() => handleUnlink(user)}>
                            <Unlink className="w-4 h-4 mr-2" />
                            Unlink {user.role === 'rider' ? 'Rider' : 'Contractor'} Record
                          </DropdownMenuItem>
                        )}
                        {user.id !== currentUserId && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => {
                                setSelectedUser(user)
                                setDeleteDialogOpen(true)
                              }}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="w-4 h-4 mr-2" />
                              Delete User
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {/* Delete Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete User</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete {selectedUser?.name || selectedUser?.email}? 
              This action cannot be undone and will remove all associated data.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Link User Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {contractorDialog ? 'Finish contractor setup' : 'Link User to Rider Record'}
            </DialogTitle>
            <DialogDescription>
              {contractorDialog
                ? 'A contractor needs a business record and their own rider record. No deliveries are required.'
                : 'Select the rider record from your imports to connect this login to its deliveries and payments.'}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4 py-4">
            <div className="p-3 bg-muted rounded-lg">
              <p className="text-sm font-medium">User Account</p>
              <p className="text-sm text-muted-foreground">{selectedUser?.name || selectedUser?.email}</p>
              <p className="text-xs text-muted-foreground">{selectedUser?.email}</p>
              {contractorDialog && selectedUser.phone && <p className="text-xs text-muted-foreground">{selectedUser.phone}</p>}
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="user-link-choice">{contractorDialog ? 'Contractor setup' : 'Select Rider Record'}</Label>
              <Select value={selectedLinkId} onValueChange={id => { setSelectedLinkId(id); setLinkError('') }}
                disabled={contractorList !== 'ready' || loading === selectedUser?.id}>
                <SelectTrigger id="user-link-choice">
                  <SelectValue placeholder={contractorList === 'loading' ? 'Checking contractor records…' : contractorDialog ? 'Choose how to link' : 'Select a rider...'} />
                </SelectTrigger>
                <SelectContent>
                  {selectedUser?.role === 'rider' ? (
                    unlinkedRiders.length === 0 ? (
                      <SelectItem value="none" disabled>No unlinked riders available</SelectItem>
                    ) : (
                      unlinkedRiders.map((rider) => (
                        <SelectItem key={rider.id} value={rider.id}>
                          <div className="flex flex-col">
                            <span>{rider.name}</span>
                            {rider.phone && <span className="text-xs text-muted-foreground">{rider.phone}</span>}
                          </div>
                        </SelectItem>
                      ))
                    )
                  ) : (
                    <>
                      <SelectItem value={NEW_CONTRACTOR}>
                        {repair ? 'Complete current setup' : 'Create new contractor and rider'}
                      </SelectItem>
                      {unlinkedContractors.map(contractor => (
                        <SelectItem key={contractor.id} value={contractor.id}>
                          {contractor.name}{contractor.is_active === false ? ' · Inactive' : ' · Active'}
                          {contractor.phone && ` · ${contractor.phone}`}
                          {contractor.email && ` · ${contractor.email}`}
                        </SelectItem>
                      ))}
                    </>
                  )}
                </SelectContent>
              </Select>
              
              {selectedUser?.role === 'rider' && unlinkedRiders.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  All imported riders have been linked. Import new deliveries to create more rider records.
                </p>
              )}
              {contractorDialog && contractorList === 'ready' && (
                <p className="text-sm text-muted-foreground">
                  {selectedContractor ? (
                    <>
                      {selectedContractor.is_active === false && <strong>This will reactivate the contractor. </strong>}
                      Verify the owner before granting access to existing deliveries and earnings.
                    </>
                  ) : repair
                    ? 'Check the existing link and finish setting up this contractor’s own rider record.'
                    : 'Choose an existing record if this person already has one. Create a new pair only for a new contractor.'}
                </p>
              )}
              {linkError && <p role="alert" className="text-sm text-destructive">{linkError}</p>}
            </div>
          </div>
          
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleLinkUser} 
              disabled={!selectedLinkId || contractorList !== 'ready' || loading === selectedUser?.id}
            >
              {loading === selectedUser?.id ? 'Linking...' : fresh ? repair ? 'Complete setup' : 'Create and link'
                : selectedContractor?.is_active === false ? 'Reactivate and link' : 'Link Account'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={passwordDialogOpen} onOpenChange={setPasswordDialogOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>
              {passwordUser?.password_plain ? 'Reset' : 'Set'} Password
            </DialogTitle>
            <DialogDescription>
              {passwordUser?.password_plain ? 'Reset' : 'Set'} password for {passwordUser?.name || passwordUser?.email}. This will update their login credentials.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="p-3 bg-muted rounded-lg">
              <p className="text-sm font-medium">{passwordUser?.name || 'No name'}</p>
              <p className="text-xs text-muted-foreground">{passwordUser?.email}</p>
              <p className="text-xs text-muted-foreground capitalize">{passwordUser?.role}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-password">New Password</Label>
              <Input
                id="new-password"
                type="text"
                placeholder="Enter new password..."
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoFocus
              />
              <p className="text-xs text-muted-foreground">
                Minimum 6 characters. Password will be visible to admin.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPasswordDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleResetPassword} 
              disabled={!newPassword.trim() || newPassword.trim().length < 6 || loading === passwordUser?.id}
            >
              {loading === passwordUser?.id ? 'Saving...' : 'Save Password'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="sm:max-w-[450px]">
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
            <DialogDescription>
              Update user profile information.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="edit-name">Full Name</Label>
              <Input
                id="edit-name"
                placeholder="John Doe"
                value={editFormData.name}
                onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-email">Email Address</Label>
              <Input
                id="edit-email"
                type="email"
                placeholder="user@example.com"
                value={editFormData.email}
                onChange={(e) => setEditFormData({ ...editFormData, email: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-phone">Phone</Label>
              <Input
                id="edit-phone"
                placeholder="+230 XX XXX XXXX"
                value={editFormData.phone}
                onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleUpdateUser} 
              disabled={!editFormData.name || !editFormData.email || loading === editUser?.id}
            >
              {loading === editUser?.id ? 'Saving...' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create User Dialog */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="sm:max-w-[450px]">
          <DialogHeader>
            <DialogTitle>Create New User</DialogTitle>
            <DialogDescription>
              {newUser.role === 'contractor'
                ? 'New contractors get their own rider record immediately. Possible matches stay pending for you to review before approval.'
                : 'Create a new user account. The user will be approved automatically and can login immediately.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="new-name">Full Name</Label>
                <Input
                  id="new-name"
                  placeholder="John Doe"
                  value={newUser.name}
                  onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-phone">Phone (optional)</Label>
                <Input
                  id="new-phone"
                  placeholder="+233 XX XXX XXXX"
                  value={newUser.phone}
                  onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-email">Email Address</Label>
              <Input
                id="new-email"
                type="email"
                placeholder="user@example.com"
                value={newUser.email}
                onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-role">Role</Label>
              <Select value={newUser.role} onValueChange={(v) => setNewUser({ ...newUser, role: v as UserRole })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(ROLE_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-user-password">Password</Label>
              <Input
                id="new-user-password"
                type="text"
                placeholder="Min 6 characters"
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                Password will be visible to admin for sharing with the user.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleCreateUser} 
              disabled={!newUser.email || !newUser.name || !newUser.password || newUser.password.length < 6 || loading === 'create'}
            >
              {loading === 'create' ? 'Creating...' : 'Create User'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
