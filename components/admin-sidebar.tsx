"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import {
  LayoutDashboard,
  Package,
  Users,
  Receipt,
  FileText,
  Settings,
  ChevronDown,
  LogOut,
  Map,
  ShoppingBag,
  Percent,
  Wallet,
  ClipboardList,
  FilePenLine,
  ListTree,
  ScanBarcode,
  Inbox,
  IndianRupee,
  MessageSquare,
  Scale,
  CalendarClock,
} from "lucide-react"
import Image from "next/image"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import {
  canAccessPath,
  defaultHomePath,
  logoutFirebase,
  useSessionUser,
} from "@/lib/auth-session"
import { AccountModeSwitcher } from "@/components/account-mode-switcher"

const mainNavItems = [
  {
    title: "Dashboard",
    url: "/",
    icon: LayoutDashboard,
  },
  {
    title: "Orders",
    url: "/orders",
    icon: Receipt,
  },
  {
    title: "Generate Bill",
    url: "/generate-bill",
    icon: Receipt,
  },
  {
    title: "Inventory",
    url: "/inventory",
    icon: Package,
    subItems: [
      { title: "Catalog Items", url: "/inventory/catalog" },
      { title: "Draft Catalog", url: "/inventory/draft-catalog" },
      { title: "All Products", url: "/inventory" },
      { title: "Add product & batch", url: "/inventory/add" },
      { title: "Stock Inward", url: "/inventory/stock-inward" },
      { title: "Categories", url: "/inventory/categories" },
      { title: "New Category", url: "/inventory/categories?new=1" },
      { title: "Low Stock", url: "/inventory/low-stock" },
    ],
  },
  {
    title: "Loose Items",
    url: "/loose-items",
    icon: Scale,
  },
  {
    title: "Expiry",
    url: "/expiry",
    icon: CalendarClock,
  },
  {
    title: "Manage Dropdown",
    url: "/manage-dropdown",
    icon: ListTree,
    subItems: [
      { title: "All dropdowns", url: "/manage-dropdown" },
      { title: "Brand", url: "/manage-dropdown?tab=brands" },
      { title: "Tag", url: "/manage-dropdown?tab=tags" },
      { title: "Suppliers", url: "/manage-dropdown?tab=suppliers" },
      { title: "Group name", url: "/manage-dropdown?tab=groups" },
      { title: "Department", url: "/manage-dropdown?tab=departments" },
    ],
  },
  {
    title: "Draft Entries",
    url: "/draft-entries",
    icon: FilePenLine,
  },
  {
    title: "Scan & Edit",
    url: "/scan-edit",
    icon: ScanBarcode,
  },
  {
    title: "Open Draft Entries",
    url: "/open-draft-entries",
    icon: Inbox,
  },
  {
    title: "Customers",
    url: "/customers",
    icon: Users,
    subItems: [
      { title: "All Customers", url: "/customers" },
      { title: "Add Customer", url: "/customers/add" },
      { title: "Credit Accounts", url: "/customers/credit" },
    ],
  },
  {
    title: "Messaging",
    url: "/messaging",
    icon: MessageSquare,
  },
  {
    title: "Sales",
    url: "/sales",
    icon: Receipt,
    subItems: [
      { title: "Sales History", url: "/sales" },
      { title: "Today's Sales", url: "/sales/today" },
    ],
  },
  {
    title: "Reports",
    url: "/reports",
    icon: FileText,
    subItems: [
      { title: "Sales report", url: "/reports" },
      { title: "Order report", url: "/reports/orders" },
    ],
  },
  {
    title: "Master Plan",
    url: "/master-plan",
    icon: Map,
  },
  {
    title: "Purchase Catalog",
    url: "/purchase-catalog",
    icon: ShoppingBag,
  },
  {
    title: "GST Purchase Catalog",
    url: "/gst-purchase-catalog",
    icon: Percent,
  },
  {
    title: "Order Management",
    url: "/order-management",
    icon: ClipboardList,
  },
  {
    title: "Payment Management",
    url: "/payment-management",
    icon: Wallet,
  },
]

const settingsNavItems = [
  {
    title: "Settings",
    url: "/settings",
    icon: Settings,
  },
]

export function AdminSidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const { user } = useSessionUser()
  const session = user ?? { email: "", role: "employee" as const, name: "Guest" }
  const homeHref = defaultHomePath(session)
  const visibleMainItems = mainNavItems
    .map((item) => {
      if (!item.subItems) return item
      return {
        ...item,
        subItems: item.subItems.filter((subItem) => canAccessPath(session, subItem.url)),
      }
    })
    .filter((item) =>
      item.subItems ? item.subItems.length > 0 : canAccessPath(session, item.url)
    )

  return (
    <Sidebar collapsible="icon" variant="sidebar">
      <SidebarHeader className="border-b border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link href={homeHref} className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground overflow-hidden">
                  <Image
                    src="/images/samrat-market-logo.png"
                    alt="Samrat Market"
                    width={36}
                    height={36}
                    className="h-9 w-9 object-cover"
                    priority
                  />
                </div>
                <div className="flex flex-col gap-0.5 leading-none">
                  <span className="font-semibold">Samrat Market</span>
                  <span className="text-xs text-muted-foreground">Admin Panel</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Main Menu</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleMainItems.map((item) => {
                const isActive = pathname === item.url || pathname.startsWith(item.url + "/")
                const Icon = item.icon

                if (item.subItems) {
                  return (
                    <Collapsible key={item.title} defaultOpen={isActive} className="group/collapsible">
                      <SidebarMenuItem>
                        <CollapsibleTrigger asChild>
                          <SidebarMenuButton
                            className={cn(
                              isActive && "bg-sidebar-accent text-sidebar-accent-foreground"
                            )}
                          >
                            <Icon className="h-4 w-4" />
                            <span>{item.title}</span>
                            <ChevronDown className="ml-auto h-4 w-4 transition-transform group-data-[state=open]/collapsible:rotate-180" />
                          </SidebarMenuButton>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <SidebarMenuSub>
                            {item.subItems.map((subItem) => {
                              const isSubActive = pathname === subItem.url
                              return (
                                <SidebarMenuSubItem key={subItem.url}>
                                  <SidebarMenuSubButton
                                    asChild
                                    isActive={isSubActive}
                                  >
                                    <Link href={subItem.url}>{subItem.title}</Link>
                                  </SidebarMenuSubButton>
                                </SidebarMenuSubItem>
                              )
                            })}
                          </SidebarMenuSub>
                        </CollapsibleContent>
                      </SidebarMenuItem>
                    </Collapsible>
                  )
                }

                return (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton
                      asChild
                      isActive={isActive}
                    >
                      <Link href={item.url}>
                        <Icon className="h-4 w-4" />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {user?.role === "admin" && (
        <SidebarGroup>
          <SidebarGroupLabel>System</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {settingsNavItems
                .filter((item) => canAccessPath(session, item.url))
                .map((item) => {
                const isActive = pathname === item.url
                const Icon = item.icon
                return (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton asChild isActive={isActive}>
                      <Link href={item.url}>
                        <Icon className="h-4 w-4" />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border">
        {user?.role === "admin" && <AccountModeSwitcher />}
        <SidebarMenu>
          {canAccessPath(session, "/inventory/missing-cost") ? (
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                size="sm"
                isActive={pathname === "/inventory/missing-cost"}
                className="text-amber-700 dark:text-amber-400"
              >
                <Link href="/inventory/missing-cost">
                  <IndianRupee className="h-4 w-4" />
                  <span>Missing cost price</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          <SidebarMenuItem>
            <SidebarMenuButton
              size="sm"
              className="text-xs"
              onClick={async () => {
                await logoutFirebase()
                router.replace("/login")
              }}
            >
              <LogOut className="h-4 w-4" />
              <span>Logout</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton size="sm" className="text-xs text-muted-foreground">
              <span>v1.0.4</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}
