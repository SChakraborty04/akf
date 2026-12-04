import React, { useState, useEffect, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  Users,
  Building2,
  Upload,
  UserCheck,
  Plus,
  Search,
  FileSpreadsheet,
  Download,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Calendar,
  Lock,
  Unlock,
  KeyRound,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  X,
  HelpCircle,
  MapPin,
  Edit3,
  Trash2,
  Globe,
  Layers,
  Shield,
  Smartphone,
} from 'lucide-react';
import { api } from '../api/client';
import type { SHGGroup, MISUser, LocationHierarchy, MasterLocation } from '../types';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

function getTodayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getWeekdayNameFromYMD(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return 'Monday';
  const [y, m, d] = ymd.split('-').map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || 'Monday';
}

const DEFAULT_CYCLE_WEEKS = 50;

function addDaysYMD(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function getMondayAlignedCycleEndDate(startDateYmd: string, durationWeeks: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateYmd)) return '';
  const [sy, sm, sd] = startDateYmd.split('-').map(Number);
  const startDow = new Date(Date.UTC(sy, sm - 1, sd)).getUTCDay();
  const week1Monday = addDaysYMD(startDateYmd, -((startDow + 6) % 7));
  return addDaysYMD(week1Monday, Math.max(1, durationWeeks) * 7 - 1);
}

/**
 * Monday-aligned cycle week calculator matching backend `getCycleWeekInfo`.
 * Week 1 begins on the Monday of `startDateYmd`'s calendar week.
 */
function calculateCycleWeekFromStartDate(startDateYmd: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateYmd)) {
    return { weekNumber: null as number | null, isPreCycle: false, week1Monday: '' };
  }
  const today = getTodayIST();
  const [sy, sm, sd] = startDateYmd.split('-').map(Number);
  const startDow = new Date(Date.UTC(sy, sm - 1, sd)).getUTCDay();
  const diffToStartMonday = (startDow + 6) % 7;
  const week1Monday = addDaysYMD(startDateYmd, -diffToStartMonday);

  const [ty, tm, td] = today.split('-').map(Number);
  const todayDow = new Date(Date.UTC(ty, tm - 1, td)).getUTCDay();
  const diffToTodayMonday = (todayDow + 6) % 7;
  const todayWeekMonday = addDaysYMD(today, -diffToTodayMonday);

  const tMs = Date.parse(`${todayWeekMonday}T00:00:00Z`);
  const w1Ms = Date.parse(`${week1Monday}T00:00:00Z`);
  const diffDays = Math.round((tMs - w1Ms) / 86400000);

  return { weekNumber: Math.max(1, Math.floor(diffDays / 7) + 1), isPreCycle: false, week1Monday };
}

interface MasterPageProps {
  onRefresh?: () => void | Promise<void>;
  onGroupDeleted?: (deletedId: string) => void;
}

export const MasterPage: React.FC<MasterPageProps> = ({ onRefresh, onGroupDeleted }) => {
  const currentUser = api.getUser();
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin';
  const [activeTab, setActiveTab] = useState<'shg' | 'members' | 'excel' | 'users' | 'locations'>('shg');
  const [shgs, setShgs] = useState<SHGGroup[]>([]);
  const [users, setUsers] = useState<MISUser[]>([]);
  const [locations, setLocations] = useState<LocationHierarchy | null>(null);
  const [masterLocations, setMasterLocations] = useState<MasterLocation[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [savingShgLocation, setSavingShgLocation] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [defaultRules, setDefaultRules] = useState({ stampValue: 50, maxStampsPerMember: 5 });

  // Delete SHG Verification Modal State (for Registered SHGs list in SHG Master tab)
  const [deleteShgTarget, setDeleteShgTarget] = useState<SHGGroup | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState<string>('');
  const [isDeletingShg, setIsDeletingShg] = useState<boolean>(false);
  const [deleteShgError, setDeleteShgError] = useState<string | null>(null);

  // Master Location Filter & Modal State
  const [locationSearch, setLocationSearch] = useState('');
  const [locFilterState, setLocFilterState] = useState('');
  const [locFilterDistrict, setLocFilterDistrict] = useState('');
  const [locFilterBlock, setLocFilterBlock] = useState('');
  const [locFilterPanchayat, setLocFilterPanchayat] = useState('');
  const [showLocationModal, setShowLocationModal] = useState(false);
  const [editingLocation, setEditingLocation] = useState<MasterLocation | null>(null);
  const [locFormState, setLocFormState] = useState<{
    stateMode: 'select' | 'new';
    stateSelect: string;
    stateNew: string;

    districtMode: 'select' | 'new';
    districtSelect: string;
    districtNew: string;

    blockMode: 'select' | 'new';
    blockSelect: string;
    blockNew: string;

    panchayatMode: 'select' | 'new';
    panchayatSelect: string;
    panchayatNew: string;

    villageMode: 'select' | 'new';
    villageSelect: string;
    villageNew: string;

    pincode: string;
    cascadeUpdateGroups: boolean;
  }>({
    stateMode: 'select',
    stateSelect: 'Bihar',
    stateNew: '',

    districtMode: 'select',
    districtSelect: 'Patna',
    districtNew: '',

    blockMode: 'select',
    blockSelect: '',
    blockNew: '',

    panchayatMode: 'select',
    panchayatSelect: '',
    panchayatNew: '',

    villageMode: 'new',
    villageSelect: '',
    villageNew: '',

    pincode: '',
    cascadeUpdateGroups: false,
  });

  // Edit SHG Location Modal State
  const [editShgModal, setEditShgModal] = useState<{
    open: boolean;
    group: SHGGroup | null;
    state: string;
    district: string;
    block: string;
    panchayat: string;
    village: string;
    tola: string;
    address: string;
  }>({
    open: false,
    group: null,
    state: '',
    district: '',
    block: '',
    panchayat: '',
    village: '',
    tola: '',
    address: '',
  });

  // New SHG Form State
  const initialStartDate = getTodayIST();
  const [shgForm, setShgForm] = useState({
    name: '',
    hindiName: '',
    state: '',
    district: '',
    block: '',
    panchayat: '',
    village: '',
    tola: '',
    address: '',
    stampValue: 50,
    maxStampsPerMember: 5,
    meetingDay: getWeekdayNameFromYMD(initialStartDate),
    cycleNo: 1,
    durationWeeks: DEFAULT_CYCLE_WEEKS,
    startDate: initialStartDate,
    operatorUsername: '',
    operatorPassword: '',
    operatorFullName: '',
  });
  const [provisionOperatorWithShg, setProvisionOperatorWithShg] = useState(false);

  // Member Registration State
  const [selectedShgId, setSelectedShgId] = useState<string>('');
  const [memberForm, setMemberForm] = useState({
    name: '',
    hindiName: '',
    hhNo: '',
    husbandName: '',
    mobileNo: '',
    age: 30,
    caste: 'OBC',
    assignAsOperator: false,
    operatorUsername: '',
    operatorPassword: 'Pass@123',
  });
  const [shgMembersList, setShgMembersList] = useState<any[]>([]);
  const [shgUsersList, setShgUsersList] = useState<any[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  // Modal for assigning an existing enrolled member as an operator
  const [assignOperatorModal, setAssignOperatorModal] = useState<{
    isOpen: boolean;
    member: any | null;
    username: string;
    password: string;
    fullName: string;
    loading: boolean;
  }>({
    isOpen: false,
    member: null,
    username: '',
    password: 'Pass@123',
    fullName: '',
    loading: false,
  });

  // Excel Upload State
  const [excelTargetShgId, setExcelTargetShgId] = useState<string>('');
  const [excelData, setExcelData] = useState<any[]>([]);
  const [excelFileName, setExcelFileName] = useState<string>('');
  const [uploadingExcel, setUploadingExcel] = useState(false);

  // User Module State
  const [userSearch, setUserSearch] = useState('');
  const [showCreateUserModal, setShowCreateUserModal] = useState(false);
  const [newUserForm, setNewUserForm] = useState<{
    username: string;
    password: string;
    fullName: string;
    role: 'admin' | 'do' | 'shg' | 'viewer';
    groupId: string;
    assignedGroupIds: string[];
  }>({
    username: '',
    password: '',
    fullName: '',
    role: 'admin',
    groupId: '',
    assignedGroupIds: [],
  });

  // Cascading location filters for user module SHG selection
  const [userShgState, setUserShgState] = useState<string>('');
  const [userShgDistrict, setUserShgDistrict] = useState<string>('');
  const [userShgBlock, setUserShgBlock] = useState<string>('');
  const [userShgPanchayat, setUserShgPanchayat] = useState<string>('');
  const [userShgVillage, setUserShgVillage] = useState<string>('');

  const [resetPasswordModal, setResetPasswordModal] = useState<{ open: boolean; user: MISUser | null; newPass: string }>({
    open: false,
    user: null,
    newPass: '',
  });
  const [editUserModal, setEditUserModal] = useState<{
    open: boolean;
    user: MISUser | null;
    fullName: string;
    role: 'super_admin' | 'admin' | 'do' | 'shg' | 'operator' | 'viewer';
    assignedGroupIds: string[];
    isActive: boolean;
    saving: boolean;
  }>({
    open: false,
    user: null,
    fullName: '',
    role: 'shg',
    assignedGroupIds: [],
    isActive: true,
    saving: false,
  });
  const [showPass, setShowPass] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (selectedShgId) {
      loadGroupMembers(selectedShgId);
    }
  }, [selectedShgId]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [shgList, userList, locs, masterLocs, settingsData] = await Promise.all([
        api.getGroups(),
        api.getUsers(),
        api.getLocations(),
        api.getMasterLocations(),
        api.getSettings().catch(() => null),
      ]);
      setShgs(shgList);
      setUsers(userList);
      setLocations(locs);
      setMasterLocations(masterLocs);
      if (settingsData?.validationRules) {
        const nextStamp = Number(settingsData.validationRules.defaultStampValue) || 50;
        const nextMaxStamps = Number(settingsData.validationRules.maxStampsPerMeeting) || 5;
        setDefaultRules({ stampValue: nextStamp, maxStampsPerMember: nextMaxStamps });
        setShgForm((prev) =>
          prev.name.trim() === ''
            ? { ...prev, stampValue: nextStamp, maxStampsPerMember: nextMaxStamps }
            : prev,
        );
      }
      if (shgList.length > 0 && (!selectedShgId || !shgList.some((g) => g.id === selectedShgId))) {
        setSelectedShgId(shgList[0].id);
        setExcelTargetShgId(shgList[0].id);
      }
    } catch (err: any) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const loadGroupMembers = async (groupId: string) => {
    setLoadingMembers(true);
    try {
      const detail: any = await api.getGroupDetail(groupId);
      setShgMembersList(detail.members || []);
      setShgUsersList(detail.users || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingMembers(false);
    }
  };

  const showNotification = (type: 'success' | 'error', msg: string) => {
    if (type === 'success') {
      setSuccessMsg(msg);
      setTimeout(() => setSuccessMsg(null), 4000);
    } else {
      setErrorMsg(msg);
      setTimeout(() => setErrorMsg(null), 4000);
    }
  };

  // 1. Create SHG Handler
  const handleCreateShg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shgForm.name.trim()) {
      showNotification('error', 'Please enter SHG Name.');
      return;
    }
    if (
      !shgForm.state.trim() ||
      !shgForm.district.trim() ||
      !shgForm.block.trim() ||
      !shgForm.panchayat.trim() ||
      !shgForm.village.trim()
    ) {
      showNotification('error', 'State, District, Block, Gram Panchayat, and Village are required.');
      return;
    }
    if (!shgForm.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(shgForm.startDate)) {
      showNotification('error', 'Please choose a valid Cycle Start Date.');
      return;
    }
    const parsedDurationWeeks = Math.round(Number(shgForm.durationWeeks) || DEFAULT_CYCLE_WEEKS);
    if (parsedDurationWeeks < 1 || parsedDurationWeeks > DEFAULT_CYCLE_WEEKS) {
      showNotification('error', `Cycle Duration must be between 1 and ${DEFAULT_CYCLE_WEEKS} weeks.`);
      return;
    }
    if (provisionOperatorWithShg && (!shgForm.operatorUsername.trim() || !shgForm.operatorPassword.trim())) {
      showNotification('error', 'SHG Username and Initial Password are required when provisioning a PWA login.');
      return;
    }

    const derivedMeetingDay = getWeekdayNameFromYMD(shgForm.startDate);
    const parsedCycleNo = Math.max(1, Math.round(Number(shgForm.cycleNo) || 1));
    const derivedEndDate = getMondayAlignedCycleEndDate(shgForm.startDate, parsedDurationWeeks);
    const parsedStampValue = Math.max(1, Math.round(Number(shgForm.stampValue) || defaultRules.stampValue));
    const parsedMaxStamps = Math.max(1, Math.round(Number(shgForm.maxStampsPerMember) || defaultRules.maxStampsPerMember));

    try {
      setLoading(true);
      const payload: any = {
        name: shgForm.name.trim(),
        hindiName: shgForm.hindiName?.trim() || undefined,
        state: shgForm.state.trim(),
        district: shgForm.district.trim(),
        block: shgForm.block.trim(),
        panchayat: shgForm.panchayat.trim(),
        village: shgForm.village.trim(),
        tola: shgForm.tola?.trim() || undefined,
        address: shgForm.address?.trim() || undefined,
        stampValue: parsedStampValue,
        maxStampsPerMember: parsedMaxStamps,
        meetingDay: derivedMeetingDay,
        cycleNo: parsedCycleNo,
        startDate: shgForm.startDate,
        endDate: derivedEndDate,
        durationWeeks: parsedDurationWeeks,
        group: {
          name: shgForm.name.trim(),
          hindiName: shgForm.hindiName?.trim() || undefined,
          state: shgForm.state.trim(),
          district: shgForm.district.trim(),
          block: shgForm.block.trim(),
          panchayat: shgForm.panchayat.trim(),
          village: shgForm.village.trim(),
          tola: shgForm.tola?.trim() || undefined,
          address: shgForm.address?.trim() || undefined,
          stampValue: parsedStampValue,
          maxStampsPerMember: parsedMaxStamps,
          meetingDay: derivedMeetingDay,
        },
        cycle: {
          cycleNo: parsedCycleNo,
          startDate: shgForm.startDate,
          endDate: derivedEndDate,
          durationWeeks: parsedDurationWeeks,
        },
      };

      if (provisionOperatorWithShg && shgForm.operatorUsername.trim() && shgForm.operatorPassword.trim()) {
        const cleanUsername = shgForm.operatorUsername.trim().toLowerCase();
        const cleanFullName = shgForm.operatorFullName?.trim() || `${shgForm.name.trim()} User`;
        payload.operatorUsername = cleanUsername;
        payload.operatorPassword = shgForm.operatorPassword;
        payload.operatorFullName = cleanFullName;
        payload.operatorRole = 'shg';
        payload.operator = {
          username: cleanUsername,
          password: shgForm.operatorPassword,
          fullName: cleanFullName,
          role: 'shg',
        };
      }

      await api.createGroup(payload);

      if (provisionOperatorWithShg && shgForm.operatorUsername.trim()) {
        showNotification(
          'success',
          `SHG "${shgForm.name.trim()}" (Cycle ${parsedCycleNo}) created with SHG PWA user @${shgForm.operatorUsername.trim().toLowerCase()}.`,
        );
      } else {
        showNotification(
          'success',
          `SHG "${shgForm.name.trim()}" (Cycle ${parsedCycleNo}) created successfully. You can now enroll members and assign SHG PWA access.`,
        );
      }

      // reset form
      const resetDate = getTodayIST();
      setShgForm({
        name: '',
        hindiName: '',
        state: '',
        district: '',
        block: '',
        panchayat: '',
        village: '',
        tola: '',
        address: '',
        stampValue: defaultRules.stampValue,
        maxStampsPerMember: defaultRules.maxStampsPerMember,
        meetingDay: getWeekdayNameFromYMD(resetDate),
        cycleNo: 1,
        durationWeeks: DEFAULT_CYCLE_WEEKS,
        startDate: resetDate,
        operatorUsername: '',
        operatorPassword: '',
        operatorFullName: '',
      });
      setProvisionOperatorWithShg(false);
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to create SHG.');
    } finally {
      setLoading(false);
    }
  };

  // 2. Add Member Handler
  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShgId) {
      showNotification('error', 'Please select an SHG group first.');
      return;
    }
    if (!memberForm.name.trim() || !memberForm.hhNo.trim()) {
      showNotification('error', 'Member name and Household No (HH No) are required.');
      return;
    }

    if (memberForm.assignAsOperator && (!memberForm.operatorUsername.trim() || !memberForm.operatorPassword.trim())) {
      showNotification('error', 'Operator Username and Initial Password are required when assigning as operator.');
      return;
    }

    try {
      setLoadingMembers(true);
      await api.addMember(selectedShgId, {
        name: memberForm.name.trim(),
        hindiName: memberForm.hindiName?.trim() || undefined,
        hhNo: memberForm.hhNo.trim(),
        husbandName: memberForm.husbandName?.trim() || undefined,
        mobileNo: memberForm.mobileNo?.trim() || undefined,
        age: Number(memberForm.age) || undefined,
        caste: memberForm.caste || undefined,
      });

      // If assignAsOperator is true, also create user account
      if (memberForm.assignAsOperator && memberForm.operatorUsername.trim()) {
        await api.createUser({
          username: memberForm.operatorUsername.trim().toLowerCase(),
          password: memberForm.operatorPassword,
          fullName: `${memberForm.name.trim()} (${memberForm.hhNo.trim()})`,
          role: 'shg',
          groupId: selectedShgId,
          assignedGroupIds: [selectedShgId],
        });
        showNotification(
          'success',
          `Member "${memberForm.name}" enrolled and assigned SHG PWA access (@${memberForm.operatorUsername.trim().toLowerCase()}).`
        );
      } else {
        showNotification('success', `Member "${memberForm.name}" enrolled into SHG.`);
      }

      setMemberForm({
        name: '',
        hindiName: '',
        hhNo: '',
        husbandName: '',
        mobileNo: '',
        age: 30,
        caste: 'OBC',
        assignAsOperator: false,
        operatorUsername: '',
        operatorPassword: 'Pass@123',
      });
      loadGroupMembers(selectedShgId);
      await loadData(); // update member counts
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to add member.');
    } finally {
      setLoadingMembers(false);
    }
  };

  const handleOpenAssignOperator = (member: any) => {
    const shg = shgs.find((g) => g.id === selectedShgId);
    const cleanShg = (shg?.name || 'shg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    const cleanMem = (member.name || 'op').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    const cleanHh = (member.hhNo || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const suggestedUsername = `op_${cleanShg}_${cleanHh || cleanMem}`;

    setAssignOperatorModal({
      isOpen: true,
      member,
      username: suggestedUsername,
      password: 'Pass@123',
      fullName: `${member.name} (${member.hhNo || 'Operator'})`,
      loading: false,
    });
  };

  const handleAssignOperatorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignOperatorModal.member || !selectedShgId) return;
    if (!assignOperatorModal.username.trim() || !assignOperatorModal.password.trim()) {
      showNotification('error', 'Please enter Operator Username and Password.');
      return;
    }

    try {
      setAssignOperatorModal((prev) => ({ ...prev, loading: true }));
      await api.createUser({
        username: assignOperatorModal.username.trim().toLowerCase(),
        password: assignOperatorModal.password,
        fullName: assignOperatorModal.fullName.trim() || assignOperatorModal.member.name,
        role: 'shg',
        groupId: selectedShgId,
        assignedGroupIds: [selectedShgId],
      });

      showNotification(
        'success',
        `Member "${assignOperatorModal.member.name}" successfully assigned SHG PWA access (@${assignOperatorModal.username.trim().toLowerCase()})!`
      );
      setAssignOperatorModal({
        isOpen: false,
        member: null,
        username: '',
        password: 'Pass@123',
        fullName: '',
        loading: false,
      });
      loadGroupMembers(selectedShgId);
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to assign operator account.');
      setAssignOperatorModal((prev) => ({ ...prev, loading: false }));
    }
  };

  // 3. Excel Parse and Upload Handler
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setExcelFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const rawJson: any[] = XLSX.utils.sheet_to_json(ws, { defval: '' });

        // Normalize rows to expected fields
        const normalized = rawJson.map((r, idx) => ({
          hhNo: String(r['HH No'] || r['hhNo'] || r['Household No'] || `HH-${100 + idx + 1}`).trim(),
          name: String(r['Name'] || r['Member Name'] || r['name'] || '').trim(),
          hindiName: String(r['Hindi Name'] || r['hindiName'] || '').trim() || undefined,
          husbandName: String(r['Husband Name'] || r['Father Name'] || r['husbandName'] || '').trim() || undefined,
          mobileNo: String(r['Mobile'] || r['Phone'] || r['mobileNo'] || '').trim() || undefined,
          age: Number(r['Age'] || r['age']) || 30,
          caste: String(r['Caste'] || r['caste'] || 'OBC').trim(),
        })).filter(r => r.name.length > 0);

        setExcelData(normalized);
        showNotification('success', `Parsed ${normalized.length} member rows from ${file.name}.`);
      } catch (err: any) {
        showNotification('error', `Failed to read spreadsheet: ${err.message}`);
      }
    };
    reader.readAsBinaryString(file);
  };

  const handleBulkSubmit = async () => {
    if (!excelTargetShgId) {
      showNotification('error', 'Select target SHG before uploading.');
      return;
    }
    if (excelData.length === 0) {
      showNotification('error', 'No member records found to upload.');
      return;
    }

    try {
      setUploadingExcel(true);
      const res: any = await api.bulkUploadMembers(excelTargetShgId, excelData);
      showNotification('success', `Bulk import complete: ${res?.imported ?? res?.insertedCount ?? excelData.length} members added.`);
      setExcelData([]);
      setExcelFileName('');
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Bulk upload failed.');
    } finally {
      setUploadingExcel(false);
    }
  };

  const downloadSampleTemplate = () => {
    const sampleRows = [
      { 'HH No': 'HH-101', 'Name': 'Sunita Devi', 'Hindi Name': 'सुनीता देवी', 'Husband Name': 'Ramesh Kumar', 'Mobile': '9876543210', 'Age': 32, 'Caste': 'OBC' },
      { 'HH No': 'HH-102', 'Name': 'Meena Kumari', 'Hindi Name': 'मीना कुमारी', 'Husband Name': 'Shambhu Nath', 'Mobile': '9876543211', 'Age': 35, 'Caste': 'EBC' },
      { 'HH No': 'HH-103', 'Name': 'Anita Sharma', 'Hindi Name': 'अनिता शर्मा', 'Husband Name': 'Rajesh Sharma', 'Mobile': '9876543212', 'Age': 28, 'Caste': 'General' },
      { 'HH No': 'HH-104', 'Name': 'Rekha Devi', 'Hindi Name': 'रेखा देवी', 'Husband Name': 'Santosh Prasad', 'Mobile': '9876543213', 'Age': 40, 'Caste': 'SC' },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Members');
    XLSX.writeFile(wb, 'shg_members_template.xlsx');
  };

  // 4. User Module Handlers
  const handleToggleLock = async (user: MISUser) => {
    try {
      const willLock = !user.isLocked;
      await api.updateUser(user.id, { isLocked: willLock, failedLoginCount: 0 });
      showNotification('success', `User "${user.username}" ${willLock ? 'locked' : 'unlocked'} successfully.`);
      loadData();
    } catch (err: any) {
      showNotification('error', err.message || 'Could not update lock status.');
    }
  };

  const handleToggleActive = async (user: MISUser) => {
    try {
      const willActive = !user.isActive;
      await api.updateUser(user.id, { isActive: willActive });
      showNotification('success', `User "${user.username}" ${willActive ? 'activated' : 'deactivated'}.`);
      loadData();
    } catch (err: any) {
      showNotification('error', err.message || 'Could not update user status.');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserForm.username.trim() || !newUserForm.password || !newUserForm.fullName.trim()) {
      showNotification('error', 'Username, password, and full name are required.');
      return;
    }

    if (newUserForm.role === 'shg' && !newUserForm.groupId) {
      showNotification('error', 'Please select the specified SHG for this field app recording user.');
      return;
    }

    if (newUserForm.role === 'do' && newUserForm.assignedGroupIds.length === 0) {
      showNotification('error', 'Please assign at least one SHG to this Development Officer (DO).');
      return;
    }

    try {
      await api.createUser({
        username: newUserForm.username.trim().toLowerCase(),
        password: newUserForm.password,
        fullName: newUserForm.fullName.trim(),
        role: newUserForm.role,
        groupId: newUserForm.role === 'shg' ? newUserForm.groupId : (newUserForm.assignedGroupIds[0] || undefined),
        assignedGroupIds: newUserForm.role === 'do' ? newUserForm.assignedGroupIds : (newUserForm.role === 'shg' ? [newUserForm.groupId] : []),
      });
      showNotification('success', `User account "@${newUserForm.username}" created successfully with role ${newUserForm.role.toUpperCase()}.`);
      setShowCreateUserModal(false);
      setNewUserForm({
        username: '',
        password: '',
        fullName: '',
        role: 'admin',
        groupId: '',
        assignedGroupIds: [],
      });
      loadData();
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to create user account.');
    }
  };

  const openEditUserModal = (user: MISUser) => {
    const initialGroups = Array.from(
      new Set(
        [
          ...(Array.isArray(user.assignedGroupIds) ? user.assignedGroupIds : []),
          ...(user.groupId ? [user.groupId] : []),
        ].filter(Boolean)
      )
    );
    setUserShgState('');
    setUserShgDistrict('');
    setUserShgBlock('');
    setUserShgPanchayat('');
    setUserShgVillage('');
    setEditUserModal({
      open: true,
      user,
      fullName: user.fullName,
      role: user.role,
      assignedGroupIds: initialGroups,
      isActive: user.isActive,
      saving: false,
    });
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editUserModal.user) return;
    if (!editUserModal.fullName.trim()) {
      showNotification('error', 'Full name is required.');
      return;
    }

    const isSingleRole = editUserModal.role === 'shg' || editUserModal.role === 'operator';
    const isDoRole = editUserModal.role === 'do';
    const uniqueGroups = Array.from(new Set(editUserModal.assignedGroupIds.filter(Boolean)));

    if (isSingleRole && uniqueGroups.length !== 1) {
      showNotification(
        'error',
        `SHG / Operator role requires exactly 1 assigned SHG (currently ${uniqueGroups.length} selected).`
      );
      return;
    }

    if (isDoRole && uniqueGroups.length === 0) {
      showNotification('error', 'Development Officer (DO) requires at least 1 assigned SHG.');
      return;
    }

    setEditUserModal((prev) => ({ ...prev, saving: true }));
    try {
      const assignedForPayload = isSingleRole || isDoRole ? uniqueGroups : [];
      const groupIdForPayload = isSingleRole
        ? uniqueGroups[0]
        : isDoRole && uniqueGroups.length === 1
          ? uniqueGroups[0]
          : null;

      await api.updateUser(editUserModal.user.id, {
        fullName: editUserModal.fullName.trim(),
        role: editUserModal.role,
        groupId: groupIdForPayload,
        assignedGroupIds: assignedForPayload,
        isActive: editUserModal.isActive,
      });

      showNotification('success', `User "@${editUserModal.user.username}" updated successfully.`);
      setEditUserModal((prev) => ({ ...prev, open: false, user: null, saving: false }));
      loadData();
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to update user.');
      setEditUserModal((prev) => ({ ...prev, saving: false }));
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPasswordModal.user || !resetPasswordModal.newPass) return;

    try {
      await api.resetPassword(resetPasswordModal.user.id, resetPasswordModal.newPass);
      showNotification('success', `Password for "${resetPasswordModal.user.username}" has been reset.`);
      setResetPasswordModal({ open: false, user: null, newPass: '' });
      loadData();
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to reset password.');
    }
  };

  const filteredUsers = users.filter((u) => {
    const q = userSearch.toLowerCase();
    const matchAssigned = u.assignedGroupNames?.some((name) => name.toLowerCase().includes(q));
    return (
      u.username.toLowerCase().includes(q) ||
      u.fullName.toLowerCase().includes(q) ||
      u.role.toLowerCase().includes(q) ||
      (u.groupName && u.groupName.toLowerCase().includes(q)) ||
      matchAssigned
    );
  });

  // Effective current location values (from select or new input)
  const currentLocState = locFormState.stateMode === 'new' ? locFormState.stateNew : locFormState.stateSelect;
  const currentLocDistrict = locFormState.districtMode === 'new' ? locFormState.districtNew : locFormState.districtSelect;
  const currentLocBlock = locFormState.blockMode === 'new' ? locFormState.blockNew : locFormState.blockSelect;
  const currentLocPanchayat = locFormState.panchayatMode === 'new' ? locFormState.panchayatNew : locFormState.panchayatSelect;
  const currentLocVillage = locFormState.villageMode === 'new' ? locFormState.villageNew : locFormState.villageSelect;

  // Unified Cascading Geographic Hierarchy Helpers (active masterLocations + API villageHierarchy)
  const activeMasterLocations = useMemo(
    () => masterLocations.filter((l) => l.isActive !== false),
    [masterLocations],
  );

  const cascadeStates = useMemo(() => {
    const set = new Set<string>();
    activeMasterLocations.forEach((l) => l.state && set.add(l.state));
    locations?.states?.forEach((s) => s && set.add(s));
    return Array.from(set).sort();
  }, [activeMasterLocations, locations]);

  const getCascadeDistricts = (state: string) => {
    if (!state) return [];
    const set = new Set<string>();
    const stLower = state.toLowerCase();
    activeMasterLocations
      .filter((l) => l.state.toLowerCase() === stLower)
      .forEach((l) => l.district && set.add(l.district));
    const tree = locations?.villageHierarchy?.[state] || locations?.hierarchy?.[state];
    if (tree) Object.keys(tree).forEach((d) => d && set.add(d));
    return Array.from(set).sort();
  };

  const getCascadeBlocks = (state: string, district: string) => {
    if (!state || !district) return [];
    const set = new Set<string>();
    const stLower = state.toLowerCase();
    const dstLower = district.toLowerCase();
    activeMasterLocations
      .filter((l) => l.state.toLowerCase() === stLower && l.district.toLowerCase() === dstLower)
      .forEach((l) => l.block && set.add(l.block));
    const tree = locations?.villageHierarchy?.[state]?.[district] || locations?.hierarchy?.[state]?.[district];
    if (tree) Object.keys(tree).forEach((b) => b && set.add(b));
    return Array.from(set).sort();
  };

  const getCascadePanchayats = (state: string, district: string, block: string) => {
    if (!state || !district || !block) return [];
    const set = new Set<string>();
    const stLower = state.toLowerCase();
    const dstLower = district.toLowerCase();
    const blkLower = block.toLowerCase();
    activeMasterLocations
      .filter(
        (l) =>
          l.state.toLowerCase() === stLower &&
          l.district.toLowerCase() === dstLower &&
          l.block.toLowerCase() === blkLower,
      )
      .forEach((l) => l.panchayat && set.add(l.panchayat));
    const panTree = locations?.villageHierarchy?.[state]?.[district]?.[block];
    if (panTree) Object.keys(panTree).forEach((p) => p && set.add(p));
    const legacyList = locations?.hierarchy?.[state]?.[district]?.[block];
    if (legacyList) legacyList.forEach((p) => p && set.add(p));
    return Array.from(set).sort();
  };

  const getCascadeVillages = (state: string, district: string, block: string, panchayat: string) => {
    if (!state || !district || !block || !panchayat) return [];
    const set = new Set<string>();
    const stLower = state.toLowerCase();
    const dstLower = district.toLowerCase();
    const blkLower = block.toLowerCase();
    const panLower = panchayat.toLowerCase();
    activeMasterLocations
      .filter(
        (l) =>
          l.state.toLowerCase() === stLower &&
          l.district.toLowerCase() === dstLower &&
          l.block.toLowerCase() === blkLower &&
          l.panchayat.toLowerCase() === panLower,
      )
      .forEach((l) => l.village && set.add(l.village));
    const apiVillages = locations?.villageHierarchy?.[state]?.[district]?.[block]?.[panchayat];
    if (apiVillages) apiVillages.forEach((v) => v && set.add(v));
    return Array.from(set).sort();
  };

  const shgDistrictOptions = getCascadeDistricts(shgForm.state);
  const shgBlockOptions = getCascadeBlocks(shgForm.state, shgForm.district);
  const shgPanchayatOptions = getCascadePanchayats(shgForm.state, shgForm.district, shgForm.block);
  const shgVillageOptions = getCascadeVillages(shgForm.state, shgForm.district, shgForm.block, shgForm.panchayat);

  const derivedShgMeetingDay = getWeekdayNameFromYMD(shgForm.startDate);
  const shgCycleWeekPreview = calculateCycleWeekFromStartDate(shgForm.startDate);
  const derivedShgCycleEndDate = getMondayAlignedCycleEndDate(
    shgForm.startDate,
    Math.max(1, Math.min(DEFAULT_CYCLE_WEEKS, Math.round(Number(shgForm.durationWeeks) || DEFAULT_CYCLE_WEEKS))),
  );

  const editShgDistrictOptions = getCascadeDistricts(editShgModal.state);
  const editShgBlockOptions = getCascadeBlocks(editShgModal.state, editShgModal.district);
  const editShgPanchayatOptions = getCascadePanchayats(editShgModal.state, editShgModal.district, editShgModal.block);
  const editShgVillageOptions = getCascadeVillages(
    editShgModal.state,
    editShgModal.district,
    editShgModal.block,
    editShgModal.panchayat,
  );

  // Available options derived from masterLocations (including inactive master records for admin builder)
  const availableLocStates = useMemo(() => {
    return Array.from(new Set(masterLocations.map((l) => l.state).filter(Boolean))).sort();
  }, [masterLocations]);

  const availableLocDistricts = useMemo(() => {
    if (!currentLocState || locFormState.stateMode === 'new') return [];
    return Array.from(
      new Set(
        masterLocations
          .filter((l) => l.state.toLowerCase() === currentLocState.toLowerCase())
          .map((l) => l.district)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, currentLocState, locFormState.stateMode]);

  const availableLocBlocks = useMemo(() => {
    if (!currentLocState || !currentLocDistrict || locFormState.districtMode === 'new') return [];
    return Array.from(
      new Set(
        masterLocations
          .filter(
            (l) =>
              l.state.toLowerCase() === currentLocState.toLowerCase() &&
              l.district.toLowerCase() === currentLocDistrict.toLowerCase(),
          )
          .map((l) => l.block)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, currentLocState, currentLocDistrict, locFormState.districtMode]);

  const availableLocPanchayats = useMemo(() => {
    if (!currentLocState || !currentLocDistrict || !currentLocBlock || locFormState.blockMode === 'new') return [];
    return Array.from(
      new Set(
        masterLocations
          .filter(
            (l) =>
              l.state.toLowerCase() === currentLocState.toLowerCase() &&
              l.district.toLowerCase() === currentLocDistrict.toLowerCase() &&
              l.block.toLowerCase() === currentLocBlock.toLowerCase(),
          )
          .map((l) => l.panchayat)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, currentLocState, currentLocDistrict, currentLocBlock, locFormState.blockMode]);

  const availableLocVillages = useMemo(() => {
    if (!currentLocState || !currentLocDistrict || !currentLocBlock || !currentLocPanchayat || locFormState.panchayatMode === 'new')
      return [];
    return Array.from(
      new Set(
        masterLocations
          .filter(
            (l) =>
              l.state.toLowerCase() === currentLocState.toLowerCase() &&
              l.district.toLowerCase() === currentLocDistrict.toLowerCase() &&
              l.block.toLowerCase() === currentLocBlock.toLowerCase() &&
              l.panchayat.toLowerCase() === currentLocPanchayat.toLowerCase(),
          )
          .map((l) => l.village)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, currentLocState, currentLocDistrict, currentLocBlock, currentLocPanchayat, locFormState.panchayatMode]);

  // User Module Cascading SHG Filter Options (strictly scoped to selected parent)
  const userShgStates = useMemo(() => {
    return Array.from(new Set(shgs.map((g) => g.state).filter(Boolean))).sort();
  }, [shgs]);

  const userShgDistricts = useMemo(() => {
    if (!userShgState) return [];
    return Array.from(
      new Set(shgs.filter((g) => g.state === userShgState).map((g) => g.district).filter(Boolean)),
    ).sort();
  }, [shgs, userShgState]);

  const userShgBlocks = useMemo(() => {
    if (!userShgState || !userShgDistrict) return [];
    return Array.from(
      new Set(
        shgs
          .filter((g) => g.state === userShgState && g.district === userShgDistrict)
          .map((g) => g.block)
          .filter(Boolean),
      ),
    ).sort();
  }, [shgs, userShgState, userShgDistrict]);

  const userShgPanchayats = useMemo(() => {
    if (!userShgState || !userShgDistrict || !userShgBlock) return [];
    return Array.from(
      new Set(
        shgs
          .filter((g) => g.state === userShgState && g.district === userShgDistrict && g.block === userShgBlock)
          .map((g) => g.panchayat)
          .filter(Boolean),
      ),
    ).sort();
  }, [shgs, userShgState, userShgDistrict, userShgBlock]);

  const userShgVillages = useMemo(() => {
    if (!userShgState || !userShgDistrict || !userShgBlock || !userShgPanchayat) return [];
    return Array.from(
      new Set(
        shgs
          .filter(
            (g) =>
              g.state === userShgState &&
              g.district === userShgDistrict &&
              g.block === userShgBlock &&
              g.panchayat === userShgPanchayat,
          )
          .map((g) => g.village)
          .filter(Boolean) as string[],
      ),
    ).sort();
  }, [shgs, userShgState, userShgDistrict, userShgBlock, userShgPanchayat]);

  // SHGs matching current cascading dropdown selection
  const userFilteredShgs = useMemo(() => {
    return shgs.filter((g) => {
      if (userShgState && g.state !== userShgState) return false;
      if (userShgDistrict && g.district !== userShgDistrict) return false;
      if (userShgBlock && g.block !== userShgBlock) return false;
      if (userShgPanchayat && g.panchayat !== userShgPanchayat) return false;
      if (userShgVillage && g.village !== userShgVillage) return false;
      return true;
    });
  }, [shgs, userShgState, userShgDistrict, userShgBlock, userShgPanchayat, userShgVillage]);

  // Location Master Cascading Handlers
  const handleLocStateChange = (val: string) => {
    if (val === '__NEW__') {
      setLocFormState((prev) => ({
        ...prev,
        stateMode: 'new',
        stateNew: '',
        districtMode: 'new',
        districtSelect: '',
        districtNew: '',
        blockMode: 'new',
        blockSelect: '',
        blockNew: '',
        panchayatMode: 'new',
        panchayatSelect: '',
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
        pincode: '',
      }));
    } else {
      const distList = Array.from(
        new Set(masterLocations.filter((l) => l.state.toLowerCase() === val.toLowerCase()).map((l) => l.district).filter(Boolean)),
      ).sort();
      const firstDist = distList[0] || '';
      const blkList = firstDist
        ? Array.from(
            new Set(
              masterLocations
                .filter((l) => l.state.toLowerCase() === val.toLowerCase() && l.district.toLowerCase() === firstDist.toLowerCase())
                .map((l) => l.block)
                .filter(Boolean),
            ),
          ).sort()
        : [];
      const firstBlk = blkList[0] || '';
      const panList = firstBlk
        ? Array.from(
            new Set(
              masterLocations
                .filter(
                  (l) =>
                    l.state.toLowerCase() === val.toLowerCase() &&
                    l.district.toLowerCase() === firstDist.toLowerCase() &&
                    l.block.toLowerCase() === firstBlk.toLowerCase(),
                )
                .map((l) => l.panchayat)
                .filter(Boolean),
            ),
          ).sort()
        : [];
      const firstPan = panList[0] || '';
      const knownPin = masterLocations.find(
        (l) =>
          l.state.toLowerCase() === val.toLowerCase() &&
          l.district.toLowerCase() === firstDist.toLowerCase() &&
          l.block.toLowerCase() === firstBlk.toLowerCase() &&
          l.panchayat.toLowerCase() === firstPan.toLowerCase(),
      )?.pincode || '';

      setLocFormState((prev) => ({
        ...prev,
        stateMode: 'select',
        stateSelect: val,
        stateNew: '',
        districtMode: firstDist ? 'select' : 'new',
        districtSelect: firstDist,
        districtNew: '',
        blockMode: firstBlk ? 'select' : 'new',
        blockSelect: firstBlk,
        blockNew: '',
        panchayatMode: firstPan ? 'select' : 'new',
        panchayatSelect: firstPan,
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
        pincode: knownPin,
      }));
    }
  };

  const handleLocDistrictChange = (val: string) => {
    if (val === '__NEW__') {
      setLocFormState((prev) => ({
        ...prev,
        districtMode: 'new',
        districtNew: '',
        blockMode: 'new',
        blockSelect: '',
        blockNew: '',
        panchayatMode: 'new',
        panchayatSelect: '',
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
      }));
    } else {
      const currentState = locFormState.stateMode === 'new' ? locFormState.stateNew : locFormState.stateSelect;
      const blkList = Array.from(
        new Set(
          masterLocations
            .filter((l) => l.state.toLowerCase() === currentState.toLowerCase() && l.district.toLowerCase() === val.toLowerCase())
            .map((l) => l.block)
            .filter(Boolean),
        ),
      ).sort();
      const firstBlk = blkList[0] || '';
      const panList = firstBlk
        ? Array.from(
            new Set(
              masterLocations
                .filter(
                  (l) =>
                    l.state.toLowerCase() === currentState.toLowerCase() &&
                    l.district.toLowerCase() === val.toLowerCase() &&
                    l.block.toLowerCase() === firstBlk.toLowerCase(),
                )
                .map((l) => l.panchayat)
                .filter(Boolean),
            ),
          ).sort()
        : [];
      const firstPan = panList[0] || '';
      const knownPin = masterLocations.find(
        (l) =>
          l.state.toLowerCase() === currentState.toLowerCase() &&
          l.district.toLowerCase() === val.toLowerCase() &&
          l.block.toLowerCase() === firstBlk.toLowerCase() &&
          l.panchayat.toLowerCase() === firstPan.toLowerCase(),
      )?.pincode || '';

      setLocFormState((prev) => ({
        ...prev,
        districtMode: 'select',
        districtSelect: val,
        districtNew: '',
        blockMode: firstBlk ? 'select' : 'new',
        blockSelect: firstBlk,
        blockNew: '',
        panchayatMode: firstPan ? 'select' : 'new',
        panchayatSelect: firstPan,
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
        pincode: knownPin || prev.pincode,
      }));
    }
  };

  const handleLocBlockChange = (val: string) => {
    if (val === '__NEW__') {
      setLocFormState((prev) => ({
        ...prev,
        blockMode: 'new',
        blockNew: '',
        panchayatMode: 'new',
        panchayatSelect: '',
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
      }));
    } else {
      const currentState = locFormState.stateMode === 'new' ? locFormState.stateNew : locFormState.stateSelect;
      const currentDistrict = locFormState.districtMode === 'new' ? locFormState.districtNew : locFormState.districtSelect;
      const panList = Array.from(
        new Set(
          masterLocations
            .filter(
              (l) =>
                l.state.toLowerCase() === currentState.toLowerCase() &&
                l.district.toLowerCase() === currentDistrict.toLowerCase() &&
                l.block.toLowerCase() === val.toLowerCase(),
            )
            .map((l) => l.panchayat)
            .filter(Boolean),
        ),
      ).sort();
      const firstPan = panList[0] || '';
      const knownPin = masterLocations.find(
        (l) =>
          l.state.toLowerCase() === currentState.toLowerCase() &&
          l.district.toLowerCase() === currentDistrict.toLowerCase() &&
          l.block.toLowerCase() === val.toLowerCase() &&
          l.panchayat.toLowerCase() === firstPan.toLowerCase(),
      )?.pincode || '';

      setLocFormState((prev) => ({
        ...prev,
        blockMode: 'select',
        blockSelect: val,
        blockNew: '',
        panchayatMode: firstPan ? 'select' : 'new',
        panchayatSelect: firstPan,
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
        pincode: knownPin || prev.pincode,
      }));
    }
  };

  const handleLocPanchayatChange = (val: string) => {
    if (val === '__NEW__') {
      setLocFormState((prev) => ({
        ...prev,
        panchayatMode: 'new',
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
      }));
    } else {
      const currentState = locFormState.stateMode === 'new' ? locFormState.stateNew : locFormState.stateSelect;
      const currentDistrict = locFormState.districtMode === 'new' ? locFormState.districtNew : locFormState.districtSelect;
      const currentBlock = locFormState.blockMode === 'new' ? locFormState.blockNew : locFormState.blockSelect;
      const knownPin = masterLocations.find(
        (l) =>
          l.state.toLowerCase() === currentState.toLowerCase() &&
          l.district.toLowerCase() === currentDistrict.toLowerCase() &&
          l.block.toLowerCase() === currentBlock.toLowerCase() &&
          l.panchayat.toLowerCase() === val.toLowerCase(),
      )?.pincode || '';

      setLocFormState((prev) => ({
        ...prev,
        panchayatMode: 'select',
        panchayatSelect: val,
        panchayatNew: '',
        villageMode: 'new',
        villageSelect: '',
        villageNew: '',
        pincode: knownPin || prev.pincode,
      }));
    }
  };

  // Location Master Handlers
  const openAddLocationModal = () => {
    setEditingLocation(null);
    const defaultState = availableLocStates[0] || 'Bihar';
    const distList = defaultState
      ? Array.from(new Set(masterLocations.filter((l) => l.state === defaultState).map((l) => l.district).filter(Boolean))).sort()
      : [];
    const defaultDistrict = distList[0] || '';
    const blkList = defaultDistrict
      ? Array.from(new Set(masterLocations.filter((l) => l.state === defaultState && l.district === defaultDistrict).map((l) => l.block).filter(Boolean))).sort()
      : [];
    const defaultBlock = blkList[0] || '';
    const panList = defaultBlock
      ? Array.from(new Set(masterLocations.filter((l) => l.state === defaultState && l.district === defaultDistrict && l.block === defaultBlock).map((l) => l.panchayat).filter(Boolean))).sort()
      : [];
    const defaultPanchayat = panList[0] || '';
    const knownPin = masterLocations.find(
      (l) => l.state === defaultState && l.district === defaultDistrict && l.block === defaultBlock && l.panchayat === defaultPanchayat,
    )?.pincode || '';

    setLocFormState({
      stateMode: defaultState ? 'select' : 'new',
      stateSelect: defaultState,
      stateNew: '',

      districtMode: defaultDistrict ? 'select' : 'new',
      districtSelect: defaultDistrict,
      districtNew: '',

      blockMode: defaultBlock ? 'select' : 'new',
      blockSelect: defaultBlock,
      blockNew: '',

      panchayatMode: defaultPanchayat ? 'select' : 'new',
      panchayatSelect: defaultPanchayat,
      panchayatNew: '',

      villageMode: 'new',
      villageSelect: '',
      villageNew: '',

      pincode: knownPin,
      cascadeUpdateGroups: false,
    });
    setShowLocationModal(true);
  };

  const openEditLocationModal = (loc: MasterLocation) => {
    setEditingLocation(loc);
    setLocFormState({
      stateMode: 'select',
      stateSelect: loc.state,
      stateNew: loc.state,

      districtMode: 'select',
      districtSelect: loc.district,
      districtNew: loc.district,

      blockMode: 'select',
      blockSelect: loc.block,
      blockNew: loc.block,

      panchayatMode: 'select',
      panchayatSelect: loc.panchayat,
      panchayatNew: loc.panchayat,

      villageMode: 'new',
      villageSelect: loc.village,
      villageNew: loc.village,

      pincode: loc.pincode || '',
      cascadeUpdateGroups: false,
    });
    setShowLocationModal(true);
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    const state = currentLocState.trim();
    const district = currentLocDistrict.trim();
    const block = currentLocBlock.trim();
    const panchayat = currentLocPanchayat.trim();
    const village = currentLocVillage.trim();
    const pincode = locFormState.pincode.trim();

    if (!state || !district || !block || !panchayat || !village) {
      showNotification('error', 'State, District, Block, Panchayat, and Village are required.');
      return;
    }

    try {
      setSavingLocation(true);
      if (editingLocation) {
        await api.updateMasterLocation(editingLocation.id, {
          state,
          district,
          block,
          panchayat,
          village,
          pincode: pincode || undefined,
          cascadeUpdateGroups: locFormState.cascadeUpdateGroups,
        });
        showNotification('success', `Location "${village}, ${panchayat}" updated successfully.`);
      } else {
        await api.createMasterLocation({
          state,
          district,
          block,
          panchayat,
          village,
          pincode: pincode || undefined,
        });
        showNotification('success', `Master location "${village}, ${panchayat}" created successfully.`);
      }
      setShowLocationModal(false);
      setEditingLocation(null);
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to save location.');
    } finally {
      setSavingLocation(false);
    }
  };

  const handleDeleteLocation = async (loc: MasterLocation) => {
    if (!confirm(`Are you sure you want to delete or deactivate location: "${loc.village}, ${loc.panchayat}, ${loc.block}"?`)) {
      return;
    }
    try {
      const res = await api.deleteMasterLocation(loc.id);
      if (res?.note) {
        showNotification('success', res.note);
      } else {
        showNotification('success', `Location "${loc.village}" deleted.`);
      }
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to delete location.');
    }
  };

  const handleToggleLocationActive = async (loc: MasterLocation) => {
    try {
      await api.updateMasterLocation(loc.id, { isActive: !loc.isActive });
      showNotification('success', `Location "${loc.village}" marked as ${!loc.isActive ? 'active' : 'inactive'}.`);
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to update location status.');
    }
  };

  // SHG Location Edit Handlers
  const openEditShgModal = (g: SHGGroup) => {
    setEditShgModal({
      open: true,
      group: g,
      state: g.state || '',
      district: g.district || '',
      block: g.block || '',
      panchayat: g.panchayat || '',
      village: g.village || '',
      tola: g.tola || '',
      address: g.address || '',
    });
  };

  const handleSaveShgLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editShgModal.group) return;
    if (
      !editShgModal.state.trim() ||
      !editShgModal.district.trim() ||
      !editShgModal.block.trim() ||
      !editShgModal.panchayat.trim() ||
      !editShgModal.village.trim()
    ) {
      showNotification('error', 'State, District, Block, Gram Panchayat, and Village are required.');
      return;
    }
    try {
      setSavingShgLocation(true);
      await api.updateGroup(editShgModal.group.id, {
        state: editShgModal.state.trim(),
        district: editShgModal.district.trim(),
        block: editShgModal.block.trim(),
        panchayat: editShgModal.panchayat.trim(),
        village: editShgModal.village.trim(),
        tola: editShgModal.tola.trim() || null,
        address: editShgModal.address.trim() || undefined,
      });
      showNotification('success', `Location for SHG "${editShgModal.group.name}" updated successfully.`);
      setEditShgModal({ open: false, group: null, state: '', district: '', block: '', panchayat: '', village: '', tola: '', address: '' });
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      showNotification('error', err.message || 'Failed to update SHG location.');
    } finally {
      setSavingShgLocation(false);
    }
  };

  // SHG Deletion Handlers (Registered SHGs list)
  const handleOpenDeleteShgModal = (group: SHGGroup) => {
    setDeleteShgTarget(group);
    setDeleteConfirmInput('');
    setDeleteShgError(null);
  };

  const handleCloseDeleteShgModal = () => {
    if (isDeletingShg) return;
    setDeleteShgTarget(null);
    setDeleteConfirmInput('');
    setDeleteShgError(null);
  };

  const handleConfirmDeleteShg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteShgTarget || deleteConfirmInput.trim() !== deleteShgTarget.name.trim()) return;

    setIsDeletingShg(true);
    setDeleteShgError(null);
    try {
      await api.deleteGroup(deleteShgTarget.id, deleteShgTarget.name);
      const deletedId = deleteShgTarget.id;
      const deletedName = deleteShgTarget.name;

      setShgs((prev) => prev.filter((g) => g.id !== deletedId));
      if (selectedShgId === deletedId) setSelectedShgId('');
      if (excelTargetShgId === deletedId) setExcelTargetShgId('');

      onGroupDeleted?.(deletedId);
      setDeleteShgTarget(null);
      setDeleteConfirmInput('');
      showNotification('success', `Deleted SHG "${deletedName}" and all associated records.`);
      await loadData();
      await Promise.resolve(onRefresh?.()).catch(() => undefined);
    } catch (err: any) {
      setDeleteShgError(err?.message || 'Failed to delete SHG.');
    } finally {
      setIsDeletingShg(false);
    }
  };

  // Cascading Filter Options for Locations Master Tab
  const locFilterStates = useMemo(
    () => Array.from(new Set(masterLocations.map((l) => l.state).filter(Boolean))).sort(),
    [masterLocations],
  );
  const locFilterDistricts = useMemo(() => {
    if (!locFilterState) return [];
    return Array.from(
      new Set(masterLocations.filter((l) => l.state === locFilterState).map((l) => l.district).filter(Boolean)),
    ).sort();
  }, [masterLocations, locFilterState]);
  const locFilterBlocks = useMemo(() => {
    if (!locFilterState || !locFilterDistrict) return [];
    return Array.from(
      new Set(
        masterLocations
          .filter((l) => l.state === locFilterState && l.district === locFilterDistrict)
          .map((l) => l.block)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, locFilterState, locFilterDistrict]);
  const locFilterPanchayats = useMemo(() => {
    if (!locFilterState || !locFilterDistrict || !locFilterBlock) return [];
    return Array.from(
      new Set(
        masterLocations
          .filter((l) => l.state === locFilterState && l.district === locFilterDistrict && l.block === locFilterBlock)
          .map((l) => l.panchayat)
          .filter(Boolean),
      ),
    ).sort();
  }, [masterLocations, locFilterState, locFilterDistrict, locFilterBlock]);

  // Filtered master locations
  const filteredMasterLocations = useMemo(() => {
    return masterLocations.filter((loc) => {
      if (locFilterState && loc.state !== locFilterState) return false;
      if (locFilterDistrict && loc.district !== locFilterDistrict) return false;
      if (locFilterBlock && loc.block !== locFilterBlock) return false;
      if (locFilterPanchayat && loc.panchayat !== locFilterPanchayat) return false;
      if (locationSearch.trim()) {
        const q = locationSearch.toLowerCase();
        const matchState = loc.state.toLowerCase().includes(q);
        const matchDistrict = loc.district.toLowerCase().includes(q);
        const matchBlock = loc.block.toLowerCase().includes(q);
        const matchPanchayat = loc.panchayat.toLowerCase().includes(q);
        const matchVillage = loc.village.toLowerCase().includes(q);
        const matchPincode = loc.pincode?.toLowerCase().includes(q);
        if (!matchState && !matchDistrict && !matchBlock && !matchPanchayat && !matchVillage && !matchPincode) {
          return false;
        }
      }
      return true;
    });
  }, [masterLocations, locFilterState, locFilterDistrict, locFilterBlock, locFilterPanchayat, locationSearch]);

  const uniqueStatesCount = useMemo(() => new Set(masterLocations.map((l) => l.state)).size, [masterLocations]);
  const uniqueDistrictsCount = useMemo(() => new Set(masterLocations.map((l) => `${l.state}-${l.district}`)).size, [masterLocations]);
  const uniqueBlocksCount = useMemo(() => new Set(masterLocations.map((l) => `${l.district}-${l.block}`)).size, [masterLocations]);
  const uniquePanchayatsCount = useMemo(() => new Set(masterLocations.map((l) => `${l.block}-${l.panchayat}`)).size, [masterLocations]);


  return (
    <div className="space-y-6 animate-fade-in">
      {/* Toast Messages */}
      {successMsg && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-center justify-between text-xs font-semibold shadow-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="p-1 rounded-lg text-emerald-600 hover:bg-emerald-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-center justify-between text-xs font-semibold shadow-xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="p-1 rounded-lg text-rose-600 hover:bg-rose-100 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Page Header & Navigation Tabs (Aligned with MIS Light Surface Design) */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200/90 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-100">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">Master Management</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Provision new Self Help Groups, onboard members, bulk import spreadsheets, and manage user accounts.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="self-start sm:self-auto flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-emerald-600' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('shg')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'shg'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'text-slate-600 bg-slate-50 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <Building2 className="w-4 h-4" />
            <span>SHG Master (New SHG)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('members')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'members'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'text-slate-600 bg-slate-50 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Member Registration</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('excel')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'excel'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'text-slate-600 bg-slate-50 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Excel Upload (Bulk Import)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'users'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'text-slate-600 bg-slate-50 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <UserCheck className="w-4 h-4" />
            <span>User Module</span>
            <span
              className={`ml-0.5 text-[11px] px-2 py-0.5 rounded-full font-mono ${
                activeTab === 'users'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 text-slate-700'
              }`}
            >
              {users.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('locations')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'locations'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'text-slate-600 bg-slate-50 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <MapPin className="w-4 h-4" />
            <span>Location Master</span>
            <span
              className={`ml-0.5 text-[11px] px-2 py-0.5 rounded-full font-mono ${
                activeTab === 'locations'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 text-slate-700'
              }`}
            >
              {masterLocations.length}
            </span>
          </button>
        </div>
      </div>

      {/* TAB 1: SHG Master (Create SHG aligned with new cycle, location, and role design) */}
      {activeTab === 'shg' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <form onSubmit={handleCreateShg} className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-xs space-y-6">
              <div className="border-b border-slate-100 pb-4 flex items-start gap-3">
                <div className="p-2 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-100 shrink-0">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Register New Self Help Group (SHG)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Creates the SHG with full address hierarchy, initializes Cycle {shgForm.cycleNo || 1} ({shgForm.durationWeeks || DEFAULT_CYCLE_WEEKS} weeks) with zero baseline balances, and optionally provisions an SHG PWA login.
                  </p>
                </div>
              </div>

              {/* 1. SHG Identity */}
              <div className="space-y-4">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">1. SHG Identity</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      SHG Name (English) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Mahila Pragati SHG"
                      value={shgForm.name}
                      onChange={(e) => setShgForm({ ...shgForm, name: e.target.value })}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-semibold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      Local / Hindi Name
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. महिला प्रगति स्वयं सहायता समूह"
                      value={shgForm.hindiName}
                      onChange={(e) => setShgForm({ ...shgForm, hindiName: e.target.value })}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-medium focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>
                </div>
              </div>

              {/* 2. Geographic Hierarchy & Location */}
              <div className="space-y-4 pt-5 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                      2. Geographic Hierarchy &amp; Full Address
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Select State ➔ District ➔ Block ➔ Panchayat ➔ Village sequentially, then enter Tola &amp; Ward / Address
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('locations');
                      openAddLocationModal();
                    }}
                    className="self-start sm:self-auto text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-3 py-1.5 rounded-xl transition cursor-pointer"
                  >
                    + Add Village in Master
                  </button>
                </div>

                {/* Live Hierarchy Breadcrumb */}
                <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] flex items-center gap-1.5 flex-wrap">
                  <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className={shgForm.state ? 'text-slate-900 font-bold' : 'text-slate-400 italic'}>
                    {shgForm.state || 'State'}
                  </span>
                  <span className="text-slate-400">➔</span>
                  <span className={shgForm.district ? 'text-slate-900 font-bold' : 'text-slate-400 italic'}>
                    {shgForm.district || 'District'}
                  </span>
                  <span className="text-slate-400">➔</span>
                  <span className={shgForm.block ? 'text-slate-900 font-bold' : 'text-slate-400 italic'}>
                    {shgForm.block || 'Block'}
                  </span>
                  <span className="text-slate-400">➔</span>
                  <span className={shgForm.panchayat ? 'text-slate-900 font-bold' : 'text-slate-400 italic'}>
                    {shgForm.panchayat || 'Panchayat'}
                  </span>
                  <span className="text-slate-400">➔</span>
                  <span className={shgForm.village ? 'text-emerald-700 font-bold' : 'text-slate-400 italic'}>
                    {shgForm.village || 'Village'}
                  </span>
                  {shgForm.tola.trim() && (
                    <>
                      <span className="text-slate-400">➔</span>
                      <span className="text-amber-700 font-bold">{shgForm.tola.trim()}</span>
                    </>
                  )}
                  {shgForm.address.trim() && (
                    <>
                      <span className="text-slate-400">•</span>
                      <span className="text-slate-700 font-medium">{shgForm.address.trim()}</span>
                    </>
                  )}
                </div>

                {/* Row 1: State, District, Block */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      State <span className="text-rose-500">*</span>
                    </label>
                    <select
                      required
                      value={shgForm.state}
                      onChange={(e) =>
                        setShgForm({
                          ...shgForm,
                          state: e.target.value,
                          district: '',
                          block: '',
                          panchayat: '',
                          village: '',
                          tola: '',
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-white border border-slate-200 text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition cursor-pointer"
                    >
                      <option value="">-- Select State --</option>
                      {cascadeStates.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      District <span className="text-rose-500">*</span>
                    </label>
                    <select
                      required
                      disabled={!shgForm.state}
                      value={shgForm.district}
                      onChange={(e) =>
                        setShgForm({
                          ...shgForm,
                          district: e.target.value,
                          block: '',
                          panchayat: '',
                          village: '',
                          tola: '',
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-white border border-slate-200 text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="">
                        {!shgForm.state
                          ? 'Select State first'
                          : shgDistrictOptions.length === 0
                          ? 'No districts found'
                          : '-- Select District --'}
                      </option>
                      {shgDistrictOptions.map((dst) => (
                        <option key={dst} value={dst}>
                          {dst}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Block <span className="text-rose-500">*</span>
                    </label>
                    <select
                      required
                      disabled={!shgForm.district}
                      value={shgForm.block}
                      onChange={(e) =>
                        setShgForm({
                          ...shgForm,
                          block: e.target.value,
                          panchayat: '',
                          village: '',
                          tola: '',
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-white border border-slate-200 text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="">
                        {!shgForm.district
                          ? 'Select District first'
                          : shgBlockOptions.length === 0
                          ? 'No blocks found'
                          : '-- Select Block --'}
                      </option>
                      {shgBlockOptions.map((blk) => (
                        <option key={blk} value={blk}>
                          {blk}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Row 2: Gram Panchayat, Village, Tola */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Gram Panchayat <span className="text-rose-500">*</span>
                    </label>
                    <select
                      required
                      disabled={!shgForm.block}
                      value={shgForm.panchayat}
                      onChange={(e) =>
                        setShgForm({
                          ...shgForm,
                          panchayat: e.target.value,
                          village: '',
                          tola: '',
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-white border border-slate-200 text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="">
                        {!shgForm.block
                          ? 'Select Block first'
                          : shgPanchayatOptions.length === 0
                          ? 'No panchayats found'
                          : '-- Select Panchayat --'}
                      </option>
                      {shgPanchayatOptions.map((pan) => (
                        <option key={pan} value={pan}>
                          {pan}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Village <span className="text-rose-500">*</span>
                    </label>
                    <select
                      required
                      disabled={!shgForm.panchayat}
                      value={shgForm.village}
                      onChange={(e) =>
                        setShgForm({
                          ...shgForm,
                          village: e.target.value,
                          tola: '',
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-white border border-slate-200 text-slate-800 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <option value="">
                        {!shgForm.panchayat
                          ? 'Select Panchayat first'
                          : shgVillageOptions.length === 0
                          ? 'No villages in master'
                          : '-- Select Village --'}
                      </option>
                      {shgVillageOptions.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Tola / Hamlet
                    </label>
                    <input
                      type="text"
                      disabled={!shgForm.village}
                      placeholder={shgForm.village ? 'e.g. Paswan Tola' : 'Select Village first'}
                      value={shgForm.tola}
                      onChange={(e) => setShgForm({ ...shgForm, tola: e.target.value })}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-medium focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition disabled:opacity-50 disabled:cursor-not-allowed"
                    />
                  </div>
                </div>

                {/* Row 3: Ward No. / Address */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Address / Ward No. (Optional)
                  </label>
                  <input
                    type="text"
                    disabled={!shgForm.village}
                    placeholder={shgForm.village ? 'e.g. Ward No. 10, Near Community Center' : 'Select Village first'}
                    value={shgForm.address}
                    onChange={(e) => setShgForm({ ...shgForm, address: e.target.value })}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-medium focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              {/* 3. Cycle, Schedule & Savings Configuration */}
              <div className="space-y-4 pt-5 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                    3. Cycle, Schedule &amp; Savings Configuration
                  </h3>
                  <div className="flex items-center flex-wrap gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                      <Calendar className="w-3 h-3" />
                      Meeting Day: {derivedShgMeetingDay}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                      {shgCycleWeekPreview.weekNumber !== null
                        ? `Current Week: Week ${shgCycleWeekPreview.weekNumber}`
                        : 'Week —'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Current Cycle No. <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="1"
                      max="50"
                      value={shgForm.cycleNo}
                      onChange={(e) => setShgForm({ ...shgForm, cycleNo: Number(e.target.value) })}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Cycle Start Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={shgForm.startDate}
                      onChange={(e) => {
                        const nextDate = e.target.value;
                        setShgForm({
                          ...shgForm,
                          startDate: nextDate,
                          meetingDay: getWeekdayNameFromYMD(nextDate),
                        });
                      }}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-semibold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Duration (Weeks) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="1"
                      max={DEFAULT_CYCLE_WEEKS}
                      value={shgForm.durationWeeks}
                      onChange={(e) => setShgForm({ ...shgForm, durationWeeks: Number(e.target.value) })}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Cycle End Date (Auto)
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={derivedShgCycleEndDate}
                      title="Auto-computed from Cycle Start Date and Duration Weeks; pauses deposits after cycle-end week submission"
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 font-mono font-bold text-xs focus:outline-none cursor-default"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Meeting Day (Auto)
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={derivedShgMeetingDay}
                      title="Derived automatically from Cycle Start Date"
                      className="w-full px-3 py-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-emerald-800 font-bold text-xs focus:outline-none cursor-default"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Stamp Value (₹)
                    </label>
                    <input
                      type="number"
                      min="10"
                      step="10"
                      value={shgForm.stampValue}
                      onChange={(e) => setShgForm({ ...shgForm, stampValue: Number(e.target.value) })}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Max Stamps / Member
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="50"
                      value={shgForm.maxStampsPerMember}
                      onChange={(e) => setShgForm({ ...shgForm, maxStampsPerMember: Number(e.target.value) })}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs font-bold focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                    />
                  </div>
                </div>
              </div>

              {/* 4. Optional SHG PWA Login Credentials */}
              <div className="space-y-3.5 pt-4 border-t border-slate-100 bg-slate-50/80 p-4 rounded-xl border border-slate-200/80">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={provisionOperatorWithShg}
                      onChange={(e) => setProvisionOperatorWithShg(e.target.checked)}
                      className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                    />
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                      <KeyRound className="w-4 h-4 text-emerald-600" />
                      4. Provision SHG Field User (PWA Login — Optional)
                    </span>
                  </label>
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600">
                    {provisionOperatorWithShg ? 'Role: SHG (PWA User)' : 'Optional — Assign member or DO later'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  You can create a dedicated PWA field login (<code className="px-1 py-0.5 rounded bg-slate-200/70 text-slate-700 font-mono">shg</code> role) now, assign an enrolled SHG member later in Member Registration, or assign an existing Development Officer (DO) from the User Module.
                </p>

                {provisionOperatorWithShg && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-200 animate-fade-in">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                        SHG Username <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required={provisionOperatorWithShg}
                        placeholder="e.g. pragati_shg"
                        value={shgForm.operatorUsername}
                        onChange={(e) => setShgForm({ ...shgForm, operatorUsername: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                        Initial Password <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type={showPass ? 'text' : 'password'}
                          required={provisionOperatorWithShg}
                          placeholder="Min 6 characters"
                          value={shgForm.operatorPassword}
                          onChange={(e) => setShgForm({ ...shgForm, operatorPassword: e.target.value })}
                          className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass(!showPass)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                        User Full Name
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Sunita Devi (Secretary)"
                        value={shgForm.operatorFullName}
                        onChange={(e) => setShgForm({ ...shgForm, operatorFullName: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 placeholder-slate-400 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 transition"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={loading}
                  className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm shadow-emerald-600/20 transition disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {loading
                      ? 'Creating SHG...'
                      : provisionOperatorWithShg
                      ? 'Create SHG & Provision PWA User'
                      : 'Create SHG Group'}
                  </span>
                </button>
              </div>
            </form>
          </div>

          {/* Right Sidebar: Workflow Summary & Registered SHGs */}
          <div className="space-y-4">
            <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-emerald-600" />
                <span>SHG Creation Workflow</span>
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Creating an SHG executes all setup steps in one atomic transaction aligned with the cycle &amp; PWA model:
              </p>
              <ul className="text-xs text-slate-700 space-y-2 list-disc pl-4">
                <li>Stores complete 7-level address (State ➔ District ➔ Block ➔ Panchayat ➔ Village ➔ Tola ➔ Ward/Address).</li>
                <li>Initializes <strong>Cycle {shgForm.cycleNo || 1}</strong> ({shgForm.durationWeeks || DEFAULT_CYCLE_WEEKS} weeks) with Cash in Box, Loans, and Outstanding starting at ₹0.</li>
                <li>Applies Settings defaults for loan/repayment approvals (loans &amp; repayments require admin sign-off; savings auto-approve) and seeds repayment/loan shapes.</li>
                <li>Optionally provisions an <code className="px-1 rounded bg-slate-100 font-mono text-[11px]">shg</code> PWA account ready for login.</li>
              </ul>
            </div>

            <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Active SHGs ({shgs.length})</h3>
                <span className="text-[11px] font-semibold text-slate-400">Location &amp; Cycle</span>
              </div>
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {shgs.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    No active SHGs registered yet.
                  </div>
                ) : (
                  shgs.map((g) => (
                    <div
                      key={g.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 hover:border-slate-300 transition flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 truncate">{g.name}</p>
                        <p className="text-slate-500 text-[11px] truncate mt-0.5">
                          {[g.address, g.tola, g.village, g.panchayat, g.block, g.district]
                            .filter(Boolean)
                            .join(', ')}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/60 font-semibold">
                            <Layers className="w-2.5 h-2.5" />
                            Cycle {g.currentCycle?.cycleNo || 1}
                            {g.currentCycle?.currentWeek ? ` • Wk ${g.currentCycle.currentWeek}` : ''}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/60 font-bold">
                            {g.memberCount ?? 0} members
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/60 font-semibold">
                            Box ₹{(g.currentCycle?.currentBalance ?? 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditShgModal(g)}
                          title="Edit SHG Location Details"
                          className="p-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-500 hover:text-emerald-700 border border-slate-200 transition cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleOpenDeleteShgModal(g)}
                            title={`Delete ${g.name}`}
                            aria-label={`Delete ${g.name}`}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Member Registration */}
      {activeTab === 'members' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1 space-y-6">
            <form onSubmit={handleAddMember} className="bg-slate-900/90 rounded-2xl border border-slate-800 p-6 shadow-xl space-y-4">
              <div className="border-b border-slate-800 pb-3">
                <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <Users className="w-5 h-5 text-indigo-400" />
                  Individual Member Registration
                </h2>
                <p className="text-xs text-slate-400 mt-1">Enroll a new member into an existing SHG.</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Target SHG Group</label>
                <select
                  value={selectedShgId}
                  onChange={(e) => setSelectedShgId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                >
                  {shgs.map((g) => (
                    <option key={g.id} value={g.id} className="bg-slate-900">
                      {g.name} ({g.district})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Household / Passbook No (HH No) <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. HH-115"
                  value={memberForm.hhNo}
                  onChange={(e) => setMemberForm({ ...memberForm, hhNo: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Member Full Name <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Kavita Devi"
                  value={memberForm.name}
                  onChange={(e) => setMemberForm({ ...memberForm, name: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Local / Hindi Name</label>
                <input
                  type="text"
                  placeholder="e.g. कविता देवी"
                  value={memberForm.hindiName}
                  onChange={(e) => setMemberForm({ ...memberForm, hindiName: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Husband / Father's Name</label>
                <input
                  type="text"
                  placeholder="e.g. Manoj Kumar"
                  value={memberForm.husbandName}
                  onChange={(e) => setMemberForm({ ...memberForm, husbandName: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Mobile No</label>
                  <input
                    type="tel"
                    placeholder="10 digits"
                    value={memberForm.mobileNo}
                    onChange={(e) => setMemberForm({ ...memberForm, mobileNo: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Age</label>
                  <input
                    type="number"
                    min="18"
                    max="90"
                    value={memberForm.age}
                    onChange={(e) => setMemberForm({ ...memberForm, age: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Social Category / Caste</label>
                <select
                  value={memberForm.caste}
                  onChange={(e) => setMemberForm({ ...memberForm, caste: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value="OBC">OBC (Other Backward Class)</option>
                  <option value="EBC">EBC (Economically Backward Class)</option>
                  <option value="SC">SC (Scheduled Caste)</option>
                  <option value="ST">ST (Scheduled Tribe)</option>
                  <option value="General">General</option>
                  <option value="Minority">Minority</option>
                </select>
              </div>

              {/* Optional Assign as Operator Toggle */}
              <div className="pt-2 border-t border-slate-800/80 space-y-2.5 bg-slate-950/40 p-3 rounded-xl border border-slate-800">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={memberForm.assignAsOperator}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      const shg = shgs.find((g) => g.id === selectedShgId);
                      const cleanShg = (shg?.name || 'shg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
                      const cleanMem = (memberForm.name || 'op').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
                      const cleanHh = (memberForm.hhNo || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                      const suggested = `op_${cleanShg}_${cleanHh || cleanMem}`;

                      setMemberForm({
                        ...memberForm,
                        assignAsOperator: checked,
                        operatorUsername: checked && !memberForm.operatorUsername ? suggested : memberForm.operatorUsername,
                      });
                    }}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 bg-slate-800 border-slate-700 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-indigo-400" />
                    Assign as SHG Operator (PWA Login)
                  </span>
                </label>

                {memberForm.assignAsOperator && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1.5 border-t border-slate-800/60 animate-fadeIn">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Operator Username <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        required={memberForm.assignAsOperator}
                        placeholder="e.g. op_pragati_101"
                        value={memberForm.operatorUsername}
                        onChange={(e) => setMemberForm({ ...memberForm, operatorUsername: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Initial Password <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        required={memberForm.assignAsOperator}
                        placeholder="Min 6 chars"
                        value={memberForm.operatorPassword}
                        onChange={(e) => setMemberForm({ ...memberForm, operatorPassword: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={loadingMembers}
                className="w-full mt-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-sm shadow-lg shadow-indigo-600/25 transition disabled:opacity-50 cursor-pointer"
              >
                {loadingMembers
                  ? 'Enrolling...'
                  : memberForm.assignAsOperator
                  ? 'Enroll Member & Assign Operator'
                  : 'Enroll Member'}
              </button>
            </form>
          </div>

          {/* Members Table */}
          <div className="lg:col-span-2 space-y-4">
            <div className="bg-slate-900/90 rounded-2xl border border-slate-800 p-5 shadow-xl">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-800 gap-2">
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    Enrolled Members ({shgMembersList.length})
                  </h3>
                  <p className="text-xs text-slate-400">
                    Currently viewing members in: <span className="text-indigo-400 font-medium">{shgs.find(g => g.id === selectedShgId)?.name || 'Selected SHG'}</span>
                  </p>
                </div>
                <button
                  onClick={() => selectedShgId && loadGroupMembers(selectedShgId)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 self-end sm:self-auto cursor-pointer"
                  title="Refresh members roster"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingMembers ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {shgMembersList.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-sm">
                  No members registered in this SHG yet. Use the form on the left or upload an Excel sheet.
                </div>
              ) : (
                <div className="overflow-x-auto mt-4">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="pb-3 font-semibold">HH No</th>
                        <th className="pb-3 font-semibold">Name</th>
                        <th className="pb-3 font-semibold">Husband / Father</th>
                        <th className="pb-3 font-semibold">Mobile</th>
                        <th className="pb-3 font-semibold">Category</th>
                        <th className="pb-3 font-semibold">Operator Access</th>
                        <th className="pb-3 font-semibold text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {shgMembersList.map((m) => {
                        const isOp = shgUsersList.some(
                          (u) =>
                            (u.role === 'operator' || u.role === 'shg') &&
                            (u.fullName?.toLowerCase().includes(m.name?.toLowerCase()) ||
                              u.username?.toLowerCase().includes(m.hhNo?.toLowerCase().replace(/[^a-z0-9]/g, '')))
                        );

                        return (
                          <tr key={m.id} className="hover:bg-slate-800/40 transition">
                            <td className="py-3 font-mono font-bold text-indigo-400">{m.hhNo}</td>
                            <td className="py-3 font-medium text-slate-200">
                              <div>{m.name}</div>
                              {m.hindiName && <div className="text-[11px] text-slate-400">{m.hindiName}</div>}
                            </td>
                            <td className="py-3 text-slate-300">{m.husbandName || '—'}</td>
                            <td className="py-3 font-mono text-slate-300">{m.mobileNo || '—'}</td>
                            <td className="py-3">
                              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 text-[10px]">
                                {m.caste || 'OBC'}
                              </span>
                            </td>
                            <td className="py-3">
                              {isOp ? (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold flex items-center gap-1 w-fit">
                                  <Shield className="w-3 h-3 text-emerald-400" /> SHG Operator (PWA)
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleOpenAssignOperator(m)}
                                  className="px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/30 text-[11px] font-medium transition flex items-center gap-1.5 cursor-pointer shadow-xs"
                                  title={`Create PWA operator credentials for ${m.name}`}
                                >
                                  <KeyRound className="w-3 h-3 text-indigo-400" /> Assign Operator
                                </button>
                              )}
                            </td>
                            <td className="py-3 text-right">
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[10px] font-medium">
                                Active
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Excel Upload (Bulk Import) */}
      {activeTab === 'excel' && (
        <div className="space-y-6">
          <div className="bg-slate-900/90 rounded-2xl border border-slate-800 p-6 shadow-xl space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-800 gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-indigo-400" />
                  Excel / CSV Bulk Member Onboarding
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Upload an Excel workbook (.xlsx, .xls) or CSV file with member details to batch enroll up to 50 members at once.
                </p>
              </div>

              <button
                type="button"
                onClick={downloadSampleTemplate}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium border border-slate-700/80 transition shrink-0"
              >
                <Download className="w-4 h-4 text-emerald-400" />
                Download Sample Excel (.xlsx)
              </button>
            </div>

            {/* Target Group Selector & File Picker */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Select Target SHG Group <span className="text-rose-400">*</span>
                </label>
                <select
                  value={excelTargetShgId}
                  onChange={(e) => setExcelTargetShgId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800/90 border border-slate-700/80 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                >
                  {shgs.map((g) => (
                    <option key={g.id} value={g.id} className="bg-slate-900">
                      {g.name} — {g.district} ({g.memberCount} existing members)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Choose Excel / CSV File
                </label>
                <label className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 border border-dashed border-indigo-500/50 text-indigo-300 text-sm font-medium cursor-pointer transition">
                  <Upload className="w-4 h-4" />
                  {excelFileName ? excelFileName : 'Click to select spreadsheet'}
                  <input
                    type="file"
                    accept=".xlsx, .xls, .csv"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Preview Section */}
            {excelData.length > 0 && (
              <div className="space-y-4 pt-4 border-t border-slate-800">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-200">
                      Preview Parsed Records ({excelData.length})
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-xs">
                      Ready to import
                    </span>
                  </div>
                  <button
                    onClick={handleBulkSubmit}
                    disabled={uploadingExcel}
                    className="flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-lg shadow-emerald-600/25 transition disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {uploadingExcel ? 'Importing Records...' : `Import ${excelData.length} Members to SHG`}
                  </button>
                </div>

                <div className="overflow-x-auto max-h-96 rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs bg-slate-950/40">
                    <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="p-3">#</th>
                        <th className="p-3">HH No</th>
                        <th className="p-3">Name</th>
                        <th className="p-3">Hindi Name</th>
                        <th className="p-3">Husband / Father</th>
                        <th className="p-3">Mobile</th>
                        <th className="p-3">Age</th>
                        <th className="p-3">Caste</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-300">
                      {excelData.map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-800/30">
                          <td className="p-3 text-slate-500">{idx + 1}</td>
                          <td className="p-3 font-mono font-semibold text-indigo-400">{row.hhNo}</td>
                          <td className="p-3 font-medium text-slate-100">{row.name}</td>
                          <td className="p-3 text-slate-400">{row.hindiName || '—'}</td>
                          <td className="p-3">{row.husbandName || '—'}</td>
                          <td className="p-3 font-mono">{row.mobileNo || '—'}</td>
                          <td className="p-3">{row.age}</td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                              {row.caste}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: User Module */}
      {activeTab === 'users' && (
        <div className="space-y-6">
          <div className="bg-slate-900/90 rounded-2xl border border-slate-800 p-6 shadow-xl space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-800 gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-indigo-400" />
                  User Access & Security Management
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Manage Super Admins, Regional Admins, Field Operators, and Viewers. Control account lockouts, passwords, and group access.
                </p>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setNewUserForm({
                      username: '',
                      password: '',
                      fullName: '',
                      role: 'do',
                      groupId: '',
                      assignedGroupIds: [],
                    });
                    setUserShgState('');
                    setUserShgDistrict('');
                    setUserShgBlock('');
                    setUserShgPanchayat('');
                    setUserShgVillage('');
                    setShowCreateUserModal(true);
                  }}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/25 transition shrink-0 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Create New User
                </button>
              </div>
            </div>

            {/* Filter Search */}
            <div className="flex items-center gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search by username, full name, role, or group..."
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                />
              </div>
              <span className="text-xs text-slate-400">Showing {filteredUsers.length} users</span>
            </div>

            {/* Users Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="p-3.5 font-semibold">User Details</th>
                    <th className="p-3.5 font-semibold">Role</th>
                    <th className="p-3.5 font-semibold">Assigned SHG / Access</th>
                    <th className="p-3.5 font-semibold">Status & Lock</th>
                    <th className="p-3.5 font-semibold">Last Login</th>
                    <th className="p-3.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredUsers.map((u) => {
                    const roleColors: Record<string, string> = {
                      admin: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                      do: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                      shg: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
                      viewer: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
                      super_admin: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
                      operator: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
                    };

                    const roleLabels: Record<string, string> = {
                      admin: 'ADMIN',
                      do: 'DO (Dev Officer)',
                      shg: 'SHG (Field PWA)',
                      viewer: 'VIEWER',
                      super_admin: 'SUPER ADMIN',
                      operator: 'SHG OPERATOR',
                    };

                    return (
                      <tr key={u.id} className="hover:bg-slate-800/40 transition">
                        <td className="p-3.5">
                          <p className="font-semibold text-slate-100">{u.fullName}</p>
                          <p className="font-mono text-slate-400 text-[11px]">@{u.username}</p>
                        </td>

                        <td className="p-3.5">
                          <span
                            className={`px-2.5 py-1 rounded-full text-[10px] font-semibold border ${
                              roleColors[u.role] || 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {roleLabels[u.role] || u.role.replace('_', ' ').toUpperCase()}
                          </span>
                        </td>

                        <td className="p-3.5 text-slate-300">
                          {u.role === 'admin' || u.role === 'super_admin' ? (
                            <span className="text-slate-400 italic">All Groups (Global Admin)</span>
                          ) : u.role === 'viewer' ? (
                            <span className="text-slate-400 italic">All Groups (Read-only)</span>
                          ) : u.role === 'shg' || u.role === 'operator' ? (
                            <div className="flex items-center gap-1.5">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                                PWA
                              </span>
                              <span className="font-medium text-slate-200">{u.groupName || 'Unassigned SHG'}</span>
                            </div>
                          ) : u.role === 'do' ? (
                            u.assignedGroupNames && u.assignedGroupNames.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1.5 max-w-sm">
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                  {u.assignedGroupNames.length} SHGs
                                </span>
                                {u.assignedGroupNames.slice(0, 3).map((name, i) => (
                                  <span key={i} className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] truncate max-w-[110px]" title={name}>
                                    {name}
                                  </span>
                                ))}
                                {u.assignedGroupNames.length > 3 && (
                                  <span className="text-[10px] text-slate-400 font-medium" title={u.assignedGroupNames.join(', ')}>
                                    +{u.assignedGroupNames.length - 3} more
                                  </span>
                                )}
                              </div>
                            ) : u.groupName ? (
                              <span className="font-medium text-slate-200">{u.groupName}</span>
                            ) : (
                              <span className="text-amber-400/80 italic text-[11px]">No SHGs Assigned</span>
                            )
                          ) : u.groupName ? (
                            <span className="font-medium text-slate-200">{u.groupName}</span>
                          ) : (
                            <span className="text-slate-500 italic">None</span>
                          )}
                        </td>

                        <td className="p-3.5">
                          <div className="flex items-center gap-2">
                            {u.isLocked ? (
                              <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[10px] font-semibold flex items-center gap-1">
                                <Lock className="w-3 h-3" /> Locked
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[10px] font-semibold flex items-center gap-1">
                                <Unlock className="w-3 h-3" /> Normal
                              </span>
                            )}
                            {!u.isActive && (
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                                Inactive
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="p-3.5 text-[11px]">
                          {u.lastLoginAt ? (
                            <span className="text-emerald-400 font-medium font-mono">
                              {new Date(u.lastLoginAt).toLocaleString(undefined, {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                            </span>
                          ) : (
                            <span className="text-slate-500 italic">Never</span>
                          )}
                        </td>

                        <td className="p-3.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => openEditUserModal(u)}
                              title="Edit User Role & SHGs"
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-emerald-600/30 text-emerald-400 transition cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>

                            {u.isLocked ? (
                              <button
                                onClick={() => handleToggleLock(u)}
                                title="Unlock Account"
                                className="p-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 transition"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                onClick={() => handleToggleLock(u)}
                                title="Lock Account"
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition"
                              >
                                <Lock className="w-3.5 h-3.5" />
                              </button>
                            )}

                            <button
                              onClick={() => setResetPasswordModal({ open: true, user: u, newPass: '' })}
                              title="Reset Password"
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600/30 text-indigo-400 transition"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>

                            <button
                              onClick={() => handleToggleActive(u)}
                              title={u.isActive ? 'Deactivate User' : 'Activate User'}
                              className={`p-1.5 rounded-lg text-xs font-semibold ${
                                u.isActive
                                  ? 'bg-rose-500/15 text-rose-400 hover:bg-rose-500/25'
                                  : 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                              }`}
                            >
                              {u.isActive ? 'Disable' : 'Enable'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Location Master (State, District, Block, Panchayat, Village) */}
      {activeTab === 'locations' && (
        <div className="space-y-6 animate-in fade-in">
          {/* Header & Stats Banner */}
          <div className="bg-slate-900/90 rounded-2xl border border-slate-800 p-6 shadow-xl space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-indigo-400" />
                  Geographic Location Master Data
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Add, update, or edit administrative hierarchy records (State, District, Block, Panchayat, Village) used for SHG provisioning, filtering, and reporting.
                </p>
              </div>

              <button
                onClick={openAddLocationModal}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs shadow-lg shadow-indigo-600/25 transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Master Location
              </button>
            </div>

            {/* Geographic KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">States Covered</span>
                  <Globe className="w-4 h-4 text-indigo-400" />
                </div>
                <div className="text-2xl font-bold text-slate-100 mt-1.5 font-mono">{uniqueStatesCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Authoritative Coverage</div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Active Districts</span>
                  <Building2 className="w-4 h-4 text-emerald-400" />
                </div>
                <div className="text-2xl font-bold text-emerald-400 mt-1.5 font-mono">{uniqueDistrictsCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Patna, Nalanda, Gaya...</div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Total Blocks</span>
                  <Layers className="w-4 h-4 text-amber-400" />
                </div>
                <div className="text-2xl font-bold text-amber-400 mt-1.5 font-mono">{uniqueBlocksCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Administrative zones</div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Villages</span>
                  <MapPin className="w-4 h-4 text-purple-400" />
                </div>
                <div className="text-2xl font-bold text-purple-400 mt-1.5 font-mono">{masterLocations.length}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{uniquePanchayatsCount} Panchayats</div>
              </div>
            </div>

            {/* Filter and Search Bar */}
            <div className="flex flex-col md:flex-row gap-3 pt-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search village, panchayat, block, district, pincode..."
                  value={locationSearch}
                  onChange={(e) => setLocationSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2.5 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 transition"
                />
              </div>

              {/* State Filter */}
              <select
                value={locFilterState}
                onChange={(e) => {
                  setLocFilterState(e.target.value);
                  setLocFilterDistrict('');
                  setLocFilterBlock('');
                  setLocFilterPanchayat('');
                }}
                className="px-3 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="">All States</option>
                {locFilterStates.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>

              {/* District Filter */}
              <select
                value={locFilterDistrict}
                disabled={!locFilterState}
                onChange={(e) => {
                  setLocFilterDistrict(e.target.value);
                  setLocFilterBlock('');
                  setLocFilterPanchayat('');
                }}
                className="px-3 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <option value="">{locFilterState ? 'All Districts' : 'Select State first'}</option>
                {locFilterDistricts.map((dst) => (
                  <option key={dst} value={dst}>{dst}</option>
                ))}
              </select>

              {/* Block Filter */}
              <select
                value={locFilterBlock}
                disabled={!locFilterDistrict}
                onChange={(e) => {
                  setLocFilterBlock(e.target.value);
                  setLocFilterPanchayat('');
                }}
                className="px-3 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <option value="">{locFilterDistrict ? 'All Blocks' : 'Select District first'}</option>
                {locFilterBlocks.map((blk) => (
                  <option key={blk} value={blk}>{blk}</option>
                ))}
              </select>

              {/* Panchayat Filter */}
              <select
                value={locFilterPanchayat}
                disabled={!locFilterBlock}
                onChange={(e) => setLocFilterPanchayat(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <option value="">{locFilterBlock ? 'All Panchayats' : 'Select Block first'}</option>
                {locFilterPanchayats.map((pan) => (
                  <option key={pan} value={pan}>{pan}</option>
                ))}
              </select>

              {(locationSearch || locFilterState || locFilterDistrict || locFilterBlock || locFilterPanchayat) && (
                <button
                  onClick={() => {
                    setLocationSearch('');
                    setLocFilterState('');
                    setLocFilterDistrict('');
                    setLocFilterBlock('');
                    setLocFilterPanchayat('');
                  }}
                  className="px-3 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs hover:bg-slate-700 transition cursor-pointer"
                >
                  Clear Filters
                </button>
              )}
            </div>

            {/* Locations Master Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/60 border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="p-3.5 font-semibold">State / District</th>
                    <th className="p-3.5 font-semibold">Block / Sub-District</th>
                    <th className="p-3.5 font-semibold">Gram Panchayat</th>
                    <th className="p-3.5 font-semibold">Village</th>
                    <th className="p-3.5 font-semibold">Postal Code</th>
                    <th className="p-3.5 font-semibold text-center">Active SHGs</th>
                    <th className="p-3.5 font-semibold text-center">Status</th>
                    <th className="p-3.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredMasterLocations.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-500">
                        No master locations found matching your filter criteria. Click "+ Add Master Location" to register one.
                      </td>
                    </tr>
                  ) : (
                    filteredMasterLocations.map((loc) => (
                      <tr key={loc.id} className="hover:bg-slate-800/40 transition">
                        <td className="p-3.5">
                          <p className="font-semibold text-slate-100">{loc.district}</p>
                          <p className="text-slate-400 text-[11px]">{loc.state}</p>
                        </td>

                        <td className="p-3.5">
                          <span className="font-medium text-slate-200">{loc.block}</span>
                        </td>

                        <td className="p-3.5">
                          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[11px]">
                            {loc.panchayat}
                          </span>
                        </td>

                        <td className="p-3.5">
                          <div className="flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                            <span className="font-bold text-slate-100">{loc.village}</span>
                          </div>
                        </td>

                        <td className="p-3.5 text-slate-300 font-mono text-[11px]">
                          {loc.pincode || '-'}
                        </td>

                        <td className="p-3.5 text-center">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/20">
                            <Building2 className="w-3 h-3" />
                            {loc.linkedGroupCount || 0} SHGs
                          </span>
                        </td>

                        <td className="p-3.5 text-center">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              loc.isActive
                                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                            }`}
                          >
                            {loc.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>

                        <td className="p-3.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => openEditLocationModal(loc)}
                              title="Edit Location"
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-indigo-400 transition"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>

                            <button
                              onClick={() => handleToggleLocationActive(loc)}
                              title={loc.isActive ? 'Deactivate Location' : 'Activate Location'}
                              className={`p-1.5 rounded-lg text-xs font-semibold ${
                                loc.isActive
                                  ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                  : 'bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
                              }`}
                            >
                              {loc.isActive ? 'Disable' : 'Enable'}
                            </button>

                            <button
                              onClick={() => handleDeleteLocation(loc)}
                              title="Delete Location"
                              className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/25 text-rose-400 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ADD / EDIT MASTER LOCATION MODAL */}
      {showLocationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-xl p-6 shadow-2xl space-y-5 my-8">
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-indigo-400" />
                  {editingLocation ? 'Edit Master Location Record' : 'Hierarchical Location Master Builder'}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Step-by-step administrative hierarchy: State ➔ District ➔ Block ➔ Panchayat ➔ Village ➔ PIN
                </p>
              </div>
              <button
                onClick={() => setShowLocationModal(false)}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Current Path Hierarchy Breadcrumb */}
            <div className="px-3.5 py-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-[11px] text-slate-300 flex items-center gap-1.5 flex-wrap">
              <span className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Hierarchy:</span>
              <span className={`font-semibold ${currentLocState ? 'text-indigo-300' : 'text-slate-400 italic'}`}>
                {currentLocState || 'State'}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`font-semibold ${currentLocDistrict ? 'text-indigo-300' : 'text-slate-400 italic'}`}>
                {currentLocDistrict || 'District'}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`font-semibold ${currentLocBlock ? 'text-indigo-300' : 'text-slate-400 italic'}`}>
                {currentLocBlock || 'Block'}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`font-semibold ${currentLocPanchayat ? 'text-indigo-300' : 'text-slate-400 italic'}`}>
                {currentLocPanchayat || 'Panchayat'}
              </span>
              <span className="text-slate-400">➔</span>
              <span className={`font-semibold ${currentLocVillage ? 'text-emerald-400' : 'text-slate-400 italic'}`}>
                {currentLocVillage || 'Village'}
              </span>
              {locFormState.pincode && (
                <span className="ml-auto text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  PIN: {locFormState.pincode}
                </span>
              )}
            </div>

            <form onSubmit={handleSaveLocation} className="space-y-4 text-xs">
              {/* Step 1 & Step 2: State and District */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* 1. STATE */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-[10px] flex items-center justify-center">1</span>
                      State / UT *
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const nextMode = locFormState.stateMode === 'select' ? 'new' : 'select';
                        if (nextMode === 'new') {
                          handleLocStateChange('__NEW__');
                        } else {
                          const fallbackState = availableLocStates[0] || '';
                          handleLocStateChange(fallbackState);
                        }
                      }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer"
                    >
                      {locFormState.stateMode === 'select' ? '+ Create New State' : '← Select Existing'}
                    </button>
                  </div>

                  {locFormState.stateMode === 'select' ? (
                    <select
                      value={locFormState.stateSelect}
                      onChange={(e) => handleLocStateChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-medium"
                    >
                      <option value="">-- Choose Existing State --</option>
                      {availableLocStates.map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                      <option value="__NEW__" className="text-indigo-400 font-semibold">+ Create New State...</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      autoFocus
                      placeholder="Enter new state (e.g. Bihar)"
                      value={locFormState.stateNew}
                      onChange={(e) => setLocFormState({ ...locFormState, stateNew: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-indigo-500/50 text-slate-200 text-xs focus:outline-none focus:border-indigo-400"
                    />
                  )}
                </div>

                {/* 2. DISTRICT */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-[10px] flex items-center justify-center">2</span>
                      District *
                    </label>
                    <button
                      type="button"
                      disabled={!currentLocState.trim()}
                      onClick={() => {
                        const nextMode = locFormState.districtMode === 'select' ? 'new' : 'select';
                        if (nextMode === 'new') {
                          handleLocDistrictChange('__NEW__');
                        } else {
                          const fallbackDist = availableLocDistricts[0] || '';
                          handleLocDistrictChange(fallbackDist);
                        }
                      }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {locFormState.districtMode === 'select' ? '+ Create New District' : '← Select Existing'}
                    </button>
                  </div>

                  {locFormState.districtMode === 'select' && availableLocDistricts.length > 0 ? (
                    <select
                      disabled={!currentLocState.trim()}
                      value={locFormState.districtSelect}
                      onChange={(e) => handleLocDistrictChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-medium disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <option value="">-- Choose District in {currentLocState || 'State'} --</option>
                      {availableLocDistricts.map((dst) => (
                        <option key={dst} value={dst}>{dst}</option>
                      ))}
                      <option value="__NEW__" className="text-indigo-400 font-semibold">+ Create New District...</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      disabled={!currentLocState.trim()}
                      placeholder={currentLocState.trim() ? 'Enter district name (e.g. Patna)' : 'Select or enter State first'}
                      value={locFormState.districtNew}
                      onChange={(e) => setLocFormState({ ...locFormState, districtNew: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-indigo-500/50 text-slate-200 text-xs focus:outline-none focus:border-indigo-400 disabled:opacity-45 disabled:cursor-not-allowed"
                    />
                  )}
                </div>
              </div>

              {/* Step 3 & Step 4: Block and Gram Panchayat */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* 3. BLOCK */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-[10px] flex items-center justify-center">3</span>
                      Block / Sub-District *
                    </label>
                    <button
                      type="button"
                      disabled={!currentLocDistrict.trim()}
                      onClick={() => {
                        const nextMode = locFormState.blockMode === 'select' ? 'new' : 'select';
                        if (nextMode === 'new') {
                          handleLocBlockChange('__NEW__');
                        } else {
                          const fallbackBlk = availableLocBlocks[0] || '';
                          handleLocBlockChange(fallbackBlk);
                        }
                      }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {locFormState.blockMode === 'select' ? '+ Create New Block' : '← Select Existing'}
                    </button>
                  </div>

                  {locFormState.blockMode === 'select' && availableLocBlocks.length > 0 ? (
                    <select
                      disabled={!currentLocDistrict.trim()}
                      value={locFormState.blockSelect}
                      onChange={(e) => handleLocBlockChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-medium disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <option value="">-- Choose Block in {currentLocDistrict || 'District'} --</option>
                      {availableLocBlocks.map((blk) => (
                        <option key={blk} value={blk}>{blk}</option>
                      ))}
                      <option value="__NEW__" className="text-indigo-400 font-semibold">+ Create New Block...</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      disabled={!currentLocDistrict.trim()}
                      placeholder={currentLocDistrict.trim() ? 'Enter block name (e.g. Phulwari Sharif)' : 'Select or enter District first'}
                      value={locFormState.blockNew}
                      onChange={(e) => setLocFormState({ ...locFormState, blockNew: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-indigo-500/50 text-slate-200 text-xs focus:outline-none focus:border-indigo-400 disabled:opacity-45 disabled:cursor-not-allowed"
                    />
                  )}
                </div>

                {/* 4. GRAM PANCHAYAT */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-[10px] flex items-center justify-center">4</span>
                      Gram Panchayat *
                    </label>
                    <button
                      type="button"
                      disabled={!currentLocBlock.trim()}
                      onClick={() => {
                        const nextMode = locFormState.panchayatMode === 'select' ? 'new' : 'select';
                        if (nextMode === 'new') {
                          handleLocPanchayatChange('__NEW__');
                        } else {
                          const fallbackPan = availableLocPanchayats[0] || '';
                          handleLocPanchayatChange(fallbackPan);
                        }
                      }}
                      className="text-[10px] text-indigo-400 hover:text-indigo-300 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {locFormState.panchayatMode === 'select' ? '+ Create New Panchayat' : '← Select Existing'}
                    </button>
                  </div>

                  {locFormState.panchayatMode === 'select' && availableLocPanchayats.length > 0 ? (
                    <select
                      disabled={!currentLocBlock.trim()}
                      value={locFormState.panchayatSelect}
                      onChange={(e) => handleLocPanchayatChange(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-medium disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <option value="">-- Choose Panchayat in {currentLocBlock || 'Block'} --</option>
                      {availableLocPanchayats.map((pan) => (
                        <option key={pan} value={pan}>{pan}</option>
                      ))}
                      <option value="__NEW__" className="text-indigo-400 font-semibold">+ Create New Panchayat...</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      disabled={!currentLocBlock.trim()}
                      placeholder={currentLocBlock.trim() ? 'Enter Gram Panchayat (e.g. Rampur)' : 'Select or enter Block first'}
                      value={locFormState.panchayatNew}
                      onChange={(e) => setLocFormState({ ...locFormState, panchayatNew: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-indigo-500/50 text-slate-200 text-xs focus:outline-none focus:border-indigo-400 disabled:opacity-45 disabled:cursor-not-allowed"
                    />
                  )}
                </div>
              </div>

              {/* Step 5 & Step 6: Village and Pincode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* 5. VILLAGE */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-400 font-bold text-[10px] flex items-center justify-center">5</span>
                      Village *
                    </label>
                    {availableLocVillages.length > 0 && (
                      <button
                        type="button"
                        disabled={!currentLocPanchayat.trim()}
                        onClick={() => {
                          const nextMode = locFormState.villageMode === 'select' ? 'new' : 'select';
                          setLocFormState({
                            ...locFormState,
                            villageMode: nextMode,
                            villageSelect: nextMode === 'select' ? (availableLocVillages[0] || '') : '',
                          });
                        }}
                        className="text-[10px] text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {locFormState.villageMode === 'select' ? '+ Type New Village' : '← Select Existing'}
                      </button>
                    )}
                  </div>

                  {locFormState.villageMode === 'select' && availableLocVillages.length > 0 ? (
                    <select
                      disabled={!currentLocPanchayat.trim()}
                      value={locFormState.villageSelect}
                      onChange={(e) => {
                        if (e.target.value === '__NEW__') {
                          setLocFormState({ ...locFormState, villageMode: 'new', villageNew: '' });
                        } else {
                          setLocFormState({ ...locFormState, villageSelect: e.target.value });
                        }
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-medium disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <option value="">-- Choose Existing Village in {currentLocPanchayat || 'Panchayat'} --</option>
                      {availableLocVillages.map((v) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                      <option value="__NEW__" className="text-indigo-400 font-semibold">+ Create New Village...</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      disabled={!currentLocPanchayat.trim()}
                      placeholder={currentLocPanchayat.trim() ? 'e.g. Rampur / Korji' : 'Select or enter Panchayat first'}
                      value={locFormState.villageNew}
                      onChange={(e) => setLocFormState({ ...locFormState, villageNew: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-emerald-500/50 text-slate-200 text-xs focus:outline-none focus:border-emerald-400 disabled:opacity-45 disabled:cursor-not-allowed"
                    />
                  )}
                  <p className="text-[10px] text-slate-400">
                    {locFormState.villageMode === 'new' ? 'Creating a new village record under this hierarchy' : 'Existing village record selected'}
                  </p>
                </div>

                {/* 6. POSTAL CODE / PIN */}
                <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-slate-200 font-medium flex items-center gap-1.5">
                      <span className="w-4 h-4 rounded-full bg-indigo-500/20 text-indigo-400 font-bold text-[10px] flex items-center justify-center">6</span>
                      Postal Code / PIN
                    </label>
                    <span className="text-[10px] text-slate-400 font-mono">6 digits</span>
                  </div>

                  <input
                    type="text"
                    maxLength={6}
                    placeholder="e.g. 801505"
                    value={locFormState.pincode}
                    onChange={(e) => setLocFormState({ ...locFormState, pincode: e.target.value.replace(/\D/g, '') })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
                  />
                  <p className="text-[10px] text-slate-400">
                    Indian Postal Index Number for delivery & geographic lookup
                  </p>
                </div>
              </div>

              {editingLocation && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={locFormState.cascadeUpdateGroups}
                      onChange={(e) => setLocFormState({ ...locFormState, cascadeUpdateGroups: e.target.checked })}
                      className="rounded bg-slate-800 border-slate-700 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-amber-200 text-xs">
                      Cascade update registered SHGs matching "{editingLocation.panchayat}, {editingLocation.block}" to new location details
                    </span>
                  </label>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowLocationModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-medium hover:bg-slate-700 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingLocation}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-lg shadow-indigo-600/25 transition disabled:opacity-50 cursor-pointer"
                >
                  {savingLocation ? 'Saving...' : editingLocation ? 'Update Master Location' : 'Save Master Location'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT SHG LOCATION MODAL */}
      {editShgModal.open && editShgModal.group && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-indigo-400" />
                  Edit SHG Geographic Location
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">{editShgModal.group.name}</p>
              </div>
              <button
                onClick={() => setEditShgModal({ ...editShgModal, open: false })}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveShgLocation} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">State *</label>
                  <select
                    required
                    value={editShgModal.state}
                    onChange={(e) =>
                      setEditShgModal({
                        ...editShgModal,
                        state: e.target.value,
                        district: '',
                        block: '',
                        panchayat: '',
                        village: '',
                        tola: '',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="">-- Select State --</option>
                    {cascadeStates.map((st) => (
                      <option key={st} value={st} className="bg-slate-900">
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">District *</label>
                  <select
                    required
                    disabled={!editShgModal.state}
                    value={editShgModal.district}
                    onChange={(e) =>
                      setEditShgModal({
                        ...editShgModal,
                        district: e.target.value,
                        block: '',
                        panchayat: '',
                        village: '',
                        tola: '',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <option value="">{editShgModal.state ? '-- Select District --' : 'Select State first'}</option>
                    {editShgDistrictOptions.map((dst) => (
                      <option key={dst} value={dst} className="bg-slate-900">
                        {dst}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Block *</label>
                  <select
                    required
                    disabled={!editShgModal.district}
                    value={editShgModal.block}
                    onChange={(e) =>
                      setEditShgModal({
                        ...editShgModal,
                        block: e.target.value,
                        panchayat: '',
                        village: '',
                        tola: '',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <option value="">{editShgModal.district ? '-- Select Block --' : 'Select District first'}</option>
                    {editShgBlockOptions.map((blk) => (
                      <option key={blk} value={blk} className="bg-slate-900">
                        {blk}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Gram Panchayat *</label>
                  <select
                    required
                    disabled={!editShgModal.block}
                    value={editShgModal.panchayat}
                    onChange={(e) =>
                      setEditShgModal({
                        ...editShgModal,
                        panchayat: e.target.value,
                        village: '',
                        tola: '',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <option value="">{editShgModal.block ? '-- Select Panchayat --' : 'Select Block first'}</option>
                    {editShgPanchayatOptions.map((pan) => (
                      <option key={pan} value={pan} className="bg-slate-900">
                        {pan}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Village *</label>
                  <select
                    required
                    disabled={!editShgModal.panchayat}
                    value={editShgModal.village}
                    onChange={(e) =>
                      setEditShgModal({
                        ...editShgModal,
                        village: e.target.value,
                        tola: '',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <option value="">{editShgModal.panchayat ? '-- Select Village --' : 'Select Panchayat first'}</option>
                    {editShgVillageOptions.map((v) => (
                      <option key={v} value={v} className="bg-slate-900">
                        {v}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Tola / Hamlet</label>
                  <input
                    type="text"
                    disabled={!editShgModal.village}
                    placeholder={editShgModal.village ? 'e.g. Purab Tola, Ward 2' : 'Select Village first'}
                    value={editShgModal.tola}
                    onChange={(e) => setEditShgModal({ ...editShgModal, tola: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Full Address Line</label>
                <input
                  type="text"
                  disabled={!editShgModal.village}
                  value={editShgModal.address}
                  onChange={(e) => setEditShgModal({ ...editShgModal, address: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditShgModal({ ...editShgModal, open: false })}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-medium hover:bg-slate-700 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingShgLocation}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-lg shadow-indigo-600/25 transition disabled:opacity-50"
                >
                  {savingShgLocation ? 'Saving...' : 'Update SHG Location'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE SHG VERIFICATION MODAL */}
      {deleteShgTarget && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={handleCloseDeleteShgModal}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="master-delete-shg-modal-title"
            className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="px-6 py-4 bg-rose-50/90 border-b border-rose-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-rose-100 text-rose-700 border border-rose-200 shrink-0 mt-0.5">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="master-delete-shg-modal-title" className="text-base font-bold text-slate-900">
                    Delete SHG Permanently
                  </h3>
                  <p className="text-xs text-rose-700 font-medium mt-0.5">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isDeletingShg}
                onClick={handleCloseDeleteShgModal}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-rose-100 transition-colors cursor-pointer disabled:opacity-50"
                aria-label="Close delete dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmDeleteShg} className="p-6 space-y-4">
              <div className="p-3.5 rounded-xl bg-rose-50/60 border border-rose-200/80 text-xs text-slate-700 leading-relaxed space-y-1.5">
                <p>
                  All associated data of{' '}
                  <span className="font-bold text-slate-900">{deleteShgTarget.name}</span> will be
                  permanently deleted, including:
                </p>
                <ul className="list-disc list-inside text-[11px] text-slate-600 space-y-0.5">
                  <li>All SHG members and member cycle balances</li>
                  <li>All weekly deposits, loans, and repayments</li>
                  <li>All ledger entries, loan shapes, and cycles</li>
                  <li>SHG field login accounts (DO accounts remain intact)</li>
                </ul>
              </div>

              {deleteShgError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{deleteShgError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="master-delete-shg-confirm-input"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Type{' '}
                  <span className="font-mono font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200 select-all">
                    {deleteShgTarget.name}
                  </span>{' '}
                  to confirm deletion:
                </label>
                <input
                  id="master-delete-shg-confirm-input"
                  type="text"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isDeletingShg}
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder={deleteShgTarget.name}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 font-medium focus:ring-2 focus:ring-rose-500 focus:border-rose-500 focus:outline-hidden disabled:opacity-50"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isDeletingShg}
                  onClick={handleCloseDeleteShgModal}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDeletingShg || deleteConfirmInput.trim() !== deleteShgTarget.name.trim()}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {isDeletingShg ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete SHG</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE USER MODAL */}
      {showCreateUserModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl p-6 shadow-2xl space-y-5 my-8">
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-indigo-400" />
                  Create New System User
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Provision new accounts with role-based access for Admin, DO, SHG (Field PWA), or Viewer.
                </p>
              </div>
              <button
                onClick={() => setShowCreateUserModal(false)}
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4 text-xs">
              {/* Basic Credentials */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Priya Sharma"
                    value={newUserForm.fullName}
                    onChange={(e) => setNewUserForm({ ...newUserForm, fullName: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Username *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. do_patna_central"
                    value={newUserForm.username}
                    onChange={(e) => setNewUserForm({ ...newUserForm, username: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Initial Password *</label>
                  <input
                    type="password"
                    required
                    placeholder="Min 6 characters"
                    value={newUserForm.password}
                    onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* System Role Selector */}
              <div>
                <label className="block text-slate-300 font-medium mb-1.5">User System Role *</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {[
                    { id: 'admin', label: 'Admin', desc: 'Regional Oversight' },
                    { id: 'do', label: 'DO', desc: 'Development Officer' },
                    { id: 'shg', label: 'SHG Operator', desc: 'Field PWA Login' },
                    { id: 'viewer', label: 'Viewer', desc: 'Auditor Read-only' },
                  ].map((r) => {
                    const isSelected = newUserForm.role === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setNewUserForm({
                            ...newUserForm,
                            role: r.id as any,
                            groupId: r.id === 'shg' ? newUserForm.groupId : '',
                            assignedGroupIds: r.id === 'do' ? newUserForm.assignedGroupIds : [],
                          });
                        }}
                        className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600/20 border-indigo-500 text-indigo-300 shadow-sm'
                            : 'bg-slate-950/40 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-300'
                        }`}
                      >
                        <div className="font-bold text-xs flex items-center justify-between">
                          <span>{r.label}</span>
                          {isSelected && <span className="w-2 h-2 rounded-full bg-indigo-400"></span>}
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">{r.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Role Context & Specific Configuration */}
              {newUserForm.role === 'admin' && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-slate-300 space-y-1">
                  <div className="font-semibold text-amber-300 flex items-center gap-1.5 text-xs">
                    <Shield className="w-4 h-4 text-amber-400" />
                    Administrator Account Capabilities
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Admins have full oversight across all SHGs, can manage the Geographic Location Master, view system logs, and create new <strong className="text-amber-200">Admin</strong> and <strong className="text-emerald-200">DO</strong> accounts.
                  </p>
                </div>
              )}

              {newUserForm.role === 'viewer' && (
                <div className="p-3.5 rounded-xl bg-slate-800/60 border border-slate-700/60 text-slate-300 space-y-1">
                  <div className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                    <Eye className="w-4 h-4 text-slate-400" />
                    Viewer / Auditor Access
                  </div>
                  <p className="text-[11px] text-slate-300">
                    Viewer accounts have read-only access to view MIS dashboards, passbooks, member rosters, and accounting ledgers across all SHGs without modification privileges.
                  </p>
                </div>
              )}

              {/* DO Role: Cascading Multi-SHG Selector */}
              {newUserForm.role === 'do' && (
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                    <div>
                      <div className="font-semibold text-emerald-400 flex items-center gap-1.5 text-xs">
                        <Building2 className="w-4 h-4 text-emerald-400" />
                        Development Officer (DO) - Multiple SHG Assignment
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Filter by administrative hierarchy (State ➔ District ➔ Block ➔ Panchayat ➔ Village) and assign multiple SHGs to this DO.
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        {newUserForm.assignedGroupIds.length} SHGs Assigned
                      </span>
                    </div>
                  </div>

                  {/* Cascading Location Filter Dropdowns */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {/* 1. State */}
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">State</label>
                      <select
                        value={userShgState}
                        onChange={(e) => {
                          setUserShgState(e.target.value);
                          setUserShgDistrict('');
                          setUserShgBlock('');
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All States ({userShgStates.length})</option>
                        {userShgStates.map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>

                    {/* 2. District */}
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">District</label>
                      <select
                        value={userShgDistrict}
                        disabled={!userShgState}
                        onChange={(e) => {
                          setUserShgDistrict(e.target.value);
                          setUserShgBlock('');
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <option value="">{userShgState ? `All Districts (${userShgDistricts.length})` : 'Select State first'}</option>
                        {userShgDistricts.map((dst) => (
                          <option key={dst} value={dst}>{dst}</option>
                        ))}
                      </select>
                    </div>

                    {/* 3. Block */}
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Block</label>
                      <select
                        value={userShgBlock}
                        disabled={!userShgDistrict}
                        onChange={(e) => {
                          setUserShgBlock(e.target.value);
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <option value="">{userShgDistrict ? `All Blocks (${userShgBlocks.length})` : 'Select District first'}</option>
                        {userShgBlocks.map((blk) => (
                          <option key={blk} value={blk}>{blk}</option>
                        ))}
                      </select>
                    </div>

                    {/* 4. Panchayat */}
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Panchayat</label>
                      <select
                        value={userShgPanchayat}
                        disabled={!userShgBlock}
                        onChange={(e) => {
                          setUserShgPanchayat(e.target.value);
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <option value="">{userShgBlock ? `All Panchayats (${userShgPanchayats.length})` : 'Select Block first'}</option>
                        {userShgPanchayats.map((pan) => (
                          <option key={pan} value={pan}>{pan}</option>
                        ))}
                      </select>
                    </div>

                    {/* 5. Village */}
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Village</label>
                      <select
                        value={userShgVillage}
                        disabled={!userShgPanchayat}
                        onChange={(e) => setUserShgVillage(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <option value="">{userShgPanchayat ? `All Villages (${userShgVillages.length})` : 'Select Panchayat first'}</option>
                        {userShgVillages.map((v) => (
                          <option key={v} value={v}>{v}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Multi-Select SHG List */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 font-medium">
                        SHGs in Filtered Area ({userFilteredShgs.length})
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const newIds = userFilteredShgs.map((g) => g.id);
                            const merged = Array.from(new Set([...newUserForm.assignedGroupIds, ...newIds]));
                            setNewUserForm({ ...newUserForm, assignedGroupIds: merged });
                          }}
                          className="text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
                        >
                          + Select All Filtered ({userFilteredShgs.length})
                        </button>
                        <span className="text-slate-600">|</span>
                        <button
                          type="button"
                          onClick={() => {
                            const filteredSet = new Set(userFilteredShgs.map((g) => g.id));
                            setNewUserForm({
                              ...newUserForm,
                              assignedGroupIds: newUserForm.assignedGroupIds.filter((id) => !filteredSet.has(id)),
                            });
                          }}
                          className="text-[11px] text-rose-400 hover:text-rose-300 font-semibold cursor-pointer"
                        >
                          Deselect Filtered
                        </button>
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900/90 divide-y divide-slate-800/60 p-1">
                      {userFilteredShgs.length === 0 ? (
                        <div className="p-4 text-center text-slate-500 text-xs">
                          No SHGs match the selected location filters. Adjust dropdowns above.
                        </div>
                      ) : (
                        userFilteredShgs.map((g) => {
                          const isAssigned = newUserForm.assignedGroupIds.includes(g.id);
                          return (
                            <label
                              key={g.id}
                              className={`flex items-center justify-between p-2.5 rounded-lg cursor-pointer transition ${
                                isAssigned ? 'bg-emerald-500/10' : 'hover:bg-slate-800/50'
                              }`}
                            >
                              <div className="flex items-center gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={isAssigned}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setNewUserForm({
                                        ...newUserForm,
                                        assignedGroupIds: [...newUserForm.assignedGroupIds, g.id],
                                      });
                                    } else {
                                      setNewUserForm({
                                        ...newUserForm,
                                        assignedGroupIds: newUserForm.assignedGroupIds.filter((id) => id !== g.id),
                                      });
                                    }
                                  }}
                                  className="rounded bg-slate-800 border-slate-700 text-emerald-500 focus:ring-emerald-500"
                                />
                                <div>
                                  <span className="font-semibold text-slate-100">{g.name}</span>
                                  <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                    <span>{g.village || g.panchayat || 'Village'}</span>
                                    <span>•</span>
                                    <span>{g.block}</span>
                                    <span>•</span>
                                    <span>{g.district}</span>
                                  </div>
                                </div>
                              </div>

                              <span className="text-[10px] font-mono text-slate-400">
                                {g.memberCount || 0} members
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Summary of Currently Assigned SHGs */}
                  {newUserForm.assignedGroupIds.length > 0 ? (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[11px] text-slate-400 font-medium">
                        Currently Assigned SHGs ({newUserForm.assignedGroupIds.length}):
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1.5 rounded-xl bg-slate-900 border border-slate-800">
                        {newUserForm.assignedGroupIds.map((id) => {
                          const grp = shgs.find((g) => g.id === id);
                          return (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[11px]"
                            >
                              {grp?.name || id}
                              <button
                                type="button"
                                onClick={() =>
                                  setNewUserForm({
                                    ...newUserForm,
                                    assignedGroupIds: newUserForm.assignedGroupIds.filter((gid) => gid !== id),
                                  })
                                }
                                className="hover:text-rose-400 ml-0.5"
                              >
                                ×
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs">
                      ⚠️ Please check one or more SHGs from the list above to assign to this Development Officer.
                    </div>
                  )}
                </div>
              )}

              {/* SHG Role: Single Target SHG for Field PWA Recording */}
              {newUserForm.role === 'shg' && (
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3.5">
                  <div className="border-b border-slate-800/80 pb-2.5">
                    <div className="font-semibold text-indigo-400 flex items-center gap-1.5 text-xs">
                      <Smartphone className="w-4 h-4 text-indigo-400" />
                      Field App Recording User (PWA)
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      This user logs in to the mobile Progressive Web App (PWA) to record weekly meetings, attendance, savings, and loan transactions for the specified SHG.
                    </p>
                  </div>

                  {/* Cascading Location Filter Dropdowns */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">State</label>
                      <select
                        value={userShgState}
                        onChange={(e) => {
                          setUserShgState(e.target.value);
                          setUserShgDistrict('');
                          setUserShgBlock('');
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All States ({userShgStates.length})</option>
                        {userShgStates.map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">District</label>
                      <select
                        value={userShgDistrict}
                        onChange={(e) => {
                          setUserShgDistrict(e.target.value);
                          setUserShgBlock('');
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All Districts ({userShgDistricts.length})</option>
                        {userShgDistricts.map((dst) => (
                          <option key={dst} value={dst}>{dst}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Block</label>
                      <select
                        value={userShgBlock}
                        onChange={(e) => {
                          setUserShgBlock(e.target.value);
                          setUserShgPanchayat('');
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All Blocks ({userShgBlocks.length})</option>
                        {userShgBlocks.map((blk) => (
                          <option key={blk} value={blk}>{blk}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Panchayat</label>
                      <select
                        value={userShgPanchayat}
                        onChange={(e) => {
                          setUserShgPanchayat(e.target.value);
                          setUserShgVillage('');
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All Panchayats ({userShgPanchayats.length})</option>
                        {userShgPanchayats.map((pan) => (
                          <option key={pan} value={pan}>{pan}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-400 text-[10px] font-medium mb-1">Village</label>
                      <select
                        value={userShgVillage}
                        onChange={(e) => setUserShgVillage(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">All Villages ({userShgVillages.length})</option>
                        {userShgVillages.map((v) => (
                          <option key={v} value={v}>{v}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Target SHG Select */}
                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Choose Specified SHG *
                    </label>
                    <select
                      required
                      value={newUserForm.groupId}
                      onChange={(e) =>
                        setNewUserForm({
                          ...newUserForm,
                          groupId: e.target.value,
                          assignedGroupIds: e.target.value ? [e.target.value] : [],
                        })
                      }
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-800 border border-indigo-500/50 text-slate-100 text-xs font-semibold focus:outline-none focus:border-indigo-400"
                    >
                      <option value="">-- Choose SHG from filtered area ({userFilteredShgs.length} available) --</option>
                      {userFilteredShgs.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} — {g.village || g.panchayat}, {g.block}, {g.district} ({g.memberCount || 0} members)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateUserModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-medium hover:bg-slate-700 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-lg shadow-indigo-600/25 transition cursor-pointer"
                >
                  Create User
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT USER MODAL */}
      {editUserModal.open && editUserModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Edit3 className="w-5 h-5 text-emerald-400" />
                Edit User: @{editUserModal.user.username}
              </h3>
              <button
                type="button"
                onClick={() => setEditUserModal((prev) => ({ ...prev, open: false, user: null }))}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditUser} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-slate-400 font-medium mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={editUserModal.fullName}
                    onChange={(e) => setEditUserModal({ ...editUserModal, fullName: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 font-medium mb-1">Role *</label>
                  <select
                    value={editUserModal.role}
                    onChange={(e) =>
                      setEditUserModal({
                        ...editUserModal,
                        role: e.target.value as any,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 focus:outline-none focus:border-emerald-500"
                  >
                    {editUserModal.user.role === 'super_admin' && (
                      <option value="super_admin">Super Admin (Global)</option>
                    )}
                    <option value="admin">Admin (MIS Administrator)</option>
                    <option value="do">DO (Development Officer - Multi/Single SHG)</option>
                    <option value="shg">SHG Operator (Field PWA - Single SHG)</option>
                    <option value="operator">Operator (Field PWA - Single SHG)</option>
                    <option value="viewer">Viewer (Read-only Audit)</option>
                  </select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={editUserModal.isActive}
                  onChange={(e) => setEditUserModal({ ...editUserModal, isActive: e.target.checked })}
                  className="rounded bg-slate-800 border-slate-700 text-emerald-500 focus:ring-emerald-500"
                />
                <span>Account is Active</span>
              </label>

              {(editUserModal.role === 'do' ||
                editUserModal.role === 'shg' ||
                editUserModal.role === 'operator') && (
                <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                    <div>
                      <div className="font-semibold text-emerald-400 text-xs">
                        {editUserModal.role === 'do'
                          ? 'Assigned SHGs for DO (1 or more)'
                          : 'Target SHG for Field PWA Operator (Exactly 1 required)'}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {editUserModal.role === 'do'
                          ? 'DOs with multiple SHGs will choose which SHG to open when logging into the PWA.'
                          : 'Converting to SHG Operator is allowed only when exactly 1 SHG is selected.'}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        (editUserModal.role === 'shg' || editUserModal.role === 'operator') &&
                        editUserModal.assignedGroupIds.length !== 1
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {editUserModal.assignedGroupIds.length} Selected
                    </span>
                  </div>

                  {(editUserModal.role === 'shg' || editUserModal.role === 'operator') &&
                    editUserModal.assignedGroupIds.length !== 1 && (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px]">
                        {editUserModal.assignedGroupIds.length > 1
                          ? `Multiple SHGs (${editUserModal.assignedGroupIds.length}) are currently assigned. Uncheck extra SHGs so exactly 1 remains before switching role to SHG Operator.`
                          : 'Please select exactly 1 SHG below for the SHG Operator role.'}
                      </div>
                    )}

                  {/* Cascading Location Filters */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <select
                      value={userShgState}
                      onChange={(e) => {
                        setUserShgState(e.target.value);
                        setUserShgDistrict('');
                        setUserShgBlock('');
                        setUserShgPanchayat('');
                        setUserShgVillage('');
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs"
                    >
                      <option value="">All States</option>
                      {userShgStates.map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>

                    <select
                      value={userShgDistrict}
                      disabled={!userShgState}
                      onChange={(e) => {
                        setUserShgDistrict(e.target.value);
                        setUserShgBlock('');
                        setUserShgPanchayat('');
                        setUserShgVillage('');
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs disabled:opacity-45"
                    >
                      <option value="">All Districts</option>
                      {userShgDistricts.map((dst) => (
                        <option key={dst} value={dst}>{dst}</option>
                      ))}
                    </select>

                    <select
                      value={userShgBlock}
                      disabled={!userShgDistrict}
                      onChange={(e) => {
                        setUserShgBlock(e.target.value);
                        setUserShgPanchayat('');
                        setUserShgVillage('');
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs disabled:opacity-45"
                    >
                      <option value="">All Blocks</option>
                      {userShgBlocks.map((blk) => (
                        <option key={blk} value={blk}>{blk}</option>
                      ))}
                    </select>

                    <select
                      value={userShgPanchayat}
                      disabled={!userShgBlock}
                      onChange={(e) => {
                        setUserShgPanchayat(e.target.value);
                        setUserShgVillage('');
                      }}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs disabled:opacity-45"
                    >
                      <option value="">All Panchayats</option>
                      {userShgPanchayats.map((pan) => (
                        <option key={pan} value={pan}>{pan}</option>
                      ))}
                    </select>

                    <select
                      value={userShgVillage}
                      disabled={!userShgPanchayat}
                      onChange={(e) => setUserShgVillage(e.target.value)}
                      className="px-2 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs disabled:opacity-45"
                    >
                      <option value="">All Villages</option>
                      {userShgVillages.map((v) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                  </div>

                  {/* SHG Checklist */}
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900/90 divide-y divide-slate-800/60 p-1">
                    {userFilteredShgs.map((g) => {
                      const isChecked = editUserModal.assignedGroupIds.includes(g.id);
                      return (
                        <label
                          key={g.id}
                          className={`flex items-center justify-between p-2 rounded-lg cursor-pointer transition ${
                            isChecked ? 'bg-emerald-500/10' : 'hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  if (editUserModal.role === 'shg' || editUserModal.role === 'operator') {
                                    // For SHG Operator role, selecting an SHG sets it cleanly
                                    setEditUserModal({
                                      ...editUserModal,
                                      assignedGroupIds: [g.id],
                                    });
                                  } else {
                                    setEditUserModal({
                                      ...editUserModal,
                                      assignedGroupIds: Array.from(
                                        new Set([...editUserModal.assignedGroupIds, g.id])
                                      ),
                                    });
                                  }
                                } else {
                                  setEditUserModal({
                                    ...editUserModal,
                                    assignedGroupIds: editUserModal.assignedGroupIds.filter((id) => id !== g.id),
                                  });
                                }
                              }}
                              className="rounded bg-slate-800 border-slate-700 text-emerald-500"
                            />
                            <div>
                              <div className="font-semibold text-slate-100">{g.name}</div>
                              <div className="text-[10px] text-slate-400">
                                {g.village || g.panchayat}, {g.block}, {g.district}
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">
                            {g.memberCount || 0} members
                          </span>
                        </label>
                      );
                    })}
                  </div>

                  {editUserModal.assignedGroupIds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1.5 rounded-xl bg-slate-900 border border-slate-800">
                      {editUserModal.assignedGroupIds.map((id) => {
                        const grp = shgs.find((g) => g.id === id);
                        return (
                          <span
                            key={id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[11px]"
                          >
                            {grp?.name || id}
                            <button
                              type="button"
                              onClick={() =>
                                setEditUserModal({
                                  ...editUserModal,
                                  assignedGroupIds: editUserModal.assignedGroupIds.filter((gid) => gid !== id),
                                })
                              }
                              className="hover:text-rose-400 ml-0.5 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditUserModal((prev) => ({ ...prev, open: false, user: null }))}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-medium hover:bg-slate-700 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    editUserModal.saving ||
                    ((editUserModal.role === 'shg' || editUserModal.role === 'operator') &&
                      editUserModal.assignedGroupIds.length !== 1) ||
                    (editUserModal.role === 'do' && editUserModal.assignedGroupIds.length === 0)
                  }
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-medium shadow-lg shadow-emerald-600/25 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {editUserModal.saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RESET PASSWORD MODAL */}
      {resetPasswordModal.open && resetPasswordModal.user && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-indigo-400" />
                Reset Password
              </h3>
              <button
                onClick={() => setResetPasswordModal({ open: false, user: null, newPass: '' })}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleResetPassword} className="space-y-4 text-xs">
              <p className="text-slate-400">
                Set a new password for <span className="font-semibold text-slate-200">@{resetPasswordModal.user.username}</span> ({resetPasswordModal.user.fullName}).
              </p>

              <div>
                <label className="block text-slate-300 font-medium mb-1">New Password *</label>
                <input
                  type="password"
                  required
                  placeholder="Min 6 characters"
                  value={resetPasswordModal.newPass}
                  onChange={(e) => setResetPasswordModal({ ...resetPasswordModal, newPass: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetPasswordModal({ open: false, user: null, newPass: '' })}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 font-medium hover:bg-slate-700 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-lg shadow-indigo-600/25 transition cursor-pointer"
                >
                  Update Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ASSIGN MEMBER AS OPERATOR MODAL */}
      {assignOperatorModal.isOpen && assignOperatorModal.member && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">Assign Member as Operator</h3>
                  <p className="text-xs text-slate-400">Provision PWA login credentials</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  setAssignOperatorModal({
                    isOpen: false,
                    member: null,
                    username: '',
                    password: 'Pass@123',
                    fullName: '',
                    loading: false,
                  })
                }
                className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAssignOperatorSubmit} className="space-y-3.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 space-y-1">
                <div className="text-[11px] text-slate-400 font-medium">Selected SHG Member:</div>
                <div className="font-semibold text-slate-200 text-sm">{assignOperatorModal.member.name}</div>
                <div className="text-[11px] text-indigo-400 font-mono">
                  HH No: {assignOperatorModal.member.hhNo || 'N/A'} • Group: {shgs.find((g) => g.id === selectedShgId)?.name}
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Operator Username <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. op_pragati_101"
                  value={assignOperatorModal.username}
                  onChange={(e) => setAssignOperatorModal({ ...assignOperatorModal, username: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                />
                <span className="text-[10px] text-slate-400 mt-0.5 block">
                  Username for logging into the mobile PWA app.
                </span>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Initial Password <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Min 6 characters"
                  value={assignOperatorModal.password}
                  onChange={(e) => setAssignOperatorModal({ ...assignOperatorModal, password: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Display Name</label>
                <input
                  type="text"
                  value={assignOperatorModal.fullName}
                  onChange={(e) => setAssignOperatorModal({ ...assignOperatorModal, fullName: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() =>
                    setAssignOperatorModal({
                      isOpen: false,
                      member: null,
                      username: '',
                      password: 'Pass@123',
                      fullName: '',
                      loading: false,
                    })
                  }
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assignOperatorModal.loading}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold transition text-xs shadow-md shadow-indigo-600/30 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {assignOperatorModal.loading ? 'Creating Account...' : 'Assign Operator Login'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
