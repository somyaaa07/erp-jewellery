import './App.css';

// src/App.jsx
import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

import { useAuth } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import DashboardLayout from './components/Layout/DashboardLayout';
import { Loading } from './components/ui';

import Login from './pages/Login';

// Admin & Core
const TenantsDashboard = lazy(() => import('./pages/SuperAdmin/TenantsDashboard'));
const AdminDashboard = lazy(() => import('./pages/Admin/AdminDashboard'));
const BranchManagement = lazy(() => import('./pages/Admin/BranchManagement'));
const Reports = lazy(() => import('./pages/Admin/Reports'));

// Staff Management
const StaffDashboard = lazy(() => import('./pages/staff/StaffDashboard'));
const StaffDirectory = lazy(() => import('./pages/staff/StaffDirectory'));
const StaffForm = lazy(() => import('./pages/staff/StaffForm'));
const StaffProfileView = lazy(() => import('./pages/staff/StaffProfileView'));
const AttendanceManagement = lazy(() => import('./pages/staff/AttendanceManagement'));
const LeaveManagement = lazy(() => import('./pages/staff/LeaveManagement'));
const StaffPlaceholder = lazy(() => import('./pages/staff/StaffPlaceholder'));
const StaffRolesPermissions = lazy(() => import('./pages/staff/StaffRolesPermissions'));

// Inventory
const Locations = lazy(() => import('./pages/inventory/Location'));
const DesignMaster = lazy(() => import('./pages/inventory/DesignMaster'));
const DesignDetails = lazy(() => import('./pages/inventory/DesignDetails'));
const GoldRate = lazy(() => import('./pages/inventory/DailyRate'));
const Pricing = lazy(() => import('./pages/inventory/Pricing'));
const ItemList = lazy(() => import('./pages/inventory/ItemList'));
const ItemForm = lazy(() => import('./pages/inventory/ItemForm'));
const ItemDetail = lazy(() => import('./pages/inventory/ItemDetail'));
const StockTransfer = lazy(() => import('./pages/inventory/StockTransfer'));
const StockOps = lazy(() => import('./pages/inventory/StockOps'));
const DisplayTrays = lazy(() => import('./pages/inventory/DisplayTrays'));
const DailyStockReport = lazy(() => import('./pages/inventory/DailyStockReport'));
const StorageMap = lazy(() => import('./pages/inventory/StorageMap'));
const FindStock = lazy(() => import('./pages/inventory/FindStock'));

// Purchasing, POS & Karigar
const Supplier = lazy(() => import('./pages/purchasing/Supplier'));
const Billing = lazy(() => import('./pages/pos/POSBilling'));
const Customers = lazy(() => import('./pages/pos/Customers'));
const Invoices = lazy(() => import('./pages/pos/SalesList'));
const SaleDetail = lazy(() => import('./pages/pos/SaleDetail'));
const ReturnExchange = lazy(() => import('./pages/pos/ReturnExchange'));
const InvoicePrint = lazy(() => import('./pages/pos/InvoicePrint'));
const Manufacturing = lazy(() => import('./pages/karigar/Manufacturing'));

function HomeRedirect() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  const map = {
    SUPER_ADMIN: '/super-admin/tenants',
    ADMIN: '/admin',
    MANAGER: '/inventory/items',
    SALESMAN: '/pos/billing',
    KARIGAR_INCHARGE: '/karigar',
  };
  return <Navigate to={map[user.role] || '/login'} replace />;
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastContainer position="top-right" autoClose={3000} />
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<HomeRedirect />} />

          <Route element={<ProtectedRoute><DashboardLayout /></ProtectedRoute>}>
            {/* Super Admin */}
            <Route path="/super-admin/tenants" element={
              <ProtectedRoute allowedRoles={['SUPER_ADMIN']}><TenantsDashboard /></ProtectedRoute>
            } />

            {/* Admin */}
            <Route path="/admin" element={
              <ProtectedRoute allowedRoles={['ADMIN']}><AdminDashboard /></ProtectedRoute>
            } />
            <Route path="/admin/branches" element={
              <ProtectedRoute allowedRoles={['ADMIN']}><BranchManagement /></ProtectedRoute>
            } />
            <Route path="/admin/reports" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><Reports /></ProtectedRoute>
            } />

            {/* Staff Management */}
            <Route path="/admin/staff" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffDashboard /></ProtectedRoute>
            } />
            <Route path="/admin/staff/directory" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffDirectory /></ProtectedRoute>
            } />
            <Route path="/admin/staff/add" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffForm mode="create" /></ProtectedRoute>
            } />
            <Route path="/admin/staff/:id" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffProfileView /></ProtectedRoute>
            } />
            <Route path="/admin/staff/:id/edit" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffForm mode="edit" /></ProtectedRoute>
            } />
            <Route path="/admin/staff/attendance" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><AttendanceManagement /></ProtectedRoute>
            } />
            <Route path="/admin/staff/leaves" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><LeaveManagement /></ProtectedRoute>
            } />
            <Route path="/admin/staff/roles" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffRolesPermissions /></ProtectedRoute>
            } />
            <Route path="/admin/staff/activity-logs" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StaffPlaceholder /></ProtectedRoute>
            } />

            {/* Inventory Core */}
            <Route path="/inventory/locations" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><Locations /></ProtectedRoute>
            } />
            <Route path="/inventory/designs" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><DesignMaster /></ProtectedRoute>
            } />
            <Route path="/inventory/designs/:id" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><DesignDetails /></ProtectedRoute>
            } />
            <Route path="/inventory/items" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN', 'KARIGAR_INCHARGE']}><ItemList /></ProtectedRoute>
            } />
            <Route path="/inventory/items/new" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><ItemForm /></ProtectedRoute>
            } />
            <Route path="/inventory/items/:id" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN', 'KARIGAR_INCHARGE']}><ItemDetail /></ProtectedRoute>
            } />

            {/* Storage hierarchy and counter-wise search */}
            <Route path="/inventory/storage-map" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StorageMap /></ProtectedRoute>
            } />
            <Route path="/inventory/find" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><FindStock /></ProtectedRoute>
            } />

            {/* Display trays and the daily wholesale stock report */}
            <Route path="/inventory/display-trays" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><DisplayTrays /></ProtectedRoute>
            } />
            <Route path="/inventory/daily-stock-report" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><DailyStockReport /></ProtectedRoute>
            } />

            {/* Rates & pricing */}
            <Route path="/inventory/gold-rates" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><GoldRate /></ProtectedRoute>
            } />
            <Route path="/inventory/pricing" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><Pricing /></ProtectedRoute>
            } />

            {/* Stock operations */}
            <Route path="/inventory/transfers" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StockTransfer /></ProtectedRoute>
            } />
            <Route path="/inventory/stock-ops" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><StockOps /></ProtectedRoute>
            } />

            {/* Purchasing */}
            <Route path="/purchasing/suppliers" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER']}><Supplier /></ProtectedRoute>
            } />

            {/* Sales / POS */}
            <Route path="/pos/billing" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><Billing /></ProtectedRoute>
            } />
            <Route path="/pos/invoices" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><Invoices /></ProtectedRoute>
            } />
            <Route path="/pos/sales" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><Invoices /></ProtectedRoute>
            } />
            <Route path="/pos/sales/:id" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><SaleDetail /></ProtectedRoute>
            } />
            <Route path="/pos/invoices/:id/print" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><InvoicePrint /></ProtectedRoute>
            } />
            <Route path="/pos/returns" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><ReturnExchange /></ProtectedRoute>
            } />
            <Route path="/pos/customers" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'SALESMAN']}><Customers /></ProtectedRoute>
            } />

            {/* Manufacturing */}
            <Route path="/karigar" element={
              <ProtectedRoute allowedRoles={['ADMIN', 'MANAGER', 'KARIGAR_INCHARGE']}><Manufacturing /></ProtectedRoute>
            } />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
