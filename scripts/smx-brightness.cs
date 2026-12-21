using System;
using System.Collections.Generic;
using System.Management;
using System.Runtime.InteropServices;

// MovieSMX 屏幕亮度小助手：优先 DDC/CI（外接显示器/笔记本），不支持再试 WMI。
// 常驻进程，从 stdin 读命令，stdout 逐行返回，避免鼠标拖动时反复拉起进程。
class Program
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PHYSICAL_MONITOR
    {
        public IntPtr hPhysicalMonitor;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szPhysicalMonitorDescription;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT
    {
        public int Left, Top, Right, Bottom;
    }

    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr data);

    class DdcMonitor
    {
        public IntPtr Handle;
        public uint Min;
        public uint Max;
    }

    [DllImport("user32.dll")]
    static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, out uint count);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, uint count, [Out] PHYSICAL_MONITOR[] arr);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool GetMonitorCapabilities(IntPtr hMonitor, out uint caps, out uint colorTemperatures);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool GetMonitorBrightness(IntPtr hMonitor, out uint min, out uint current, out uint max);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool SetMonitorBrightness(IntPtr hMonitor, uint value);

    [DllImport("dxva2.dll", SetLastError = true)]
    static extern bool DestroyPhysicalMonitors(uint count, PHYSICAL_MONITOR[] arr);

    const uint MC_CAPS_BRIGHTNESS = 0x1;

    static readonly List<DdcMonitor> Ddc = new List<DdcMonitor>();
    static readonly List<PHYSICAL_MONITOR[]> DdcArrays = new List<PHYSICAL_MONITOR[]>();
    static readonly List<ManagementObject> WmiMethods = new List<ManagementObject>();
    static bool _useWmi;
    static int _last = 100;

    static int ClampPercent(int v)
    {
        if (v < 0) return 0;
        if (v > 100) return 100;
        return v;
    }

    static bool EnumCallback(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr data)
    {
        uint count;
        if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hMonitor, out count) || count == 0) return true;
        PHYSICAL_MONITOR[] arr = new PHYSICAL_MONITOR[count];
        if (!GetPhysicalMonitorsFromHMONITOR(hMonitor, count, arr)) return true;
        DdcArrays.Add(arr);
        for (int i = 0; i < arr.Length; i++)
        {
            uint caps, colors;
            if (!GetMonitorCapabilities(arr[i].hPhysicalMonitor, out caps, out colors)) continue;
            if ((caps & MC_CAPS_BRIGHTNESS) == 0) continue;
            uint min, cur, max;
            if (!GetMonitorBrightness(arr[i].hPhysicalMonitor, out min, out cur, out max)) continue;
            if (max <= min) continue;
            DdcMonitor m = new DdcMonitor();
            m.Handle = arr[i].hPhysicalMonitor;
            m.Min = min;
            m.Max = max;
            Ddc.Add(m);
        }
        return true;
    }

    static bool InitDdc()
    {
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, EnumCallback, IntPtr.Zero);
        if (Ddc.Count == 0) return false;
        uint min, cur, max;
        if (GetMonitorBrightness(Ddc[0].Handle, out min, out cur, out max) && max > min)
        {
            _last = ClampPercent((int)Math.Round((cur - min) * 100.0 / (max - min)));
        }
        return true;
    }

    static bool InitWmi()
    {
        try
        {
            using (ManagementObjectSearcher s = new ManagementObjectSearcher(@"root\WMI", "SELECT CurrentBrightness FROM WmiMonitorBrightness"))
            using (ManagementObjectCollection rows = s.Get())
            {
                foreach (ManagementObject row in rows)
                {
                    object v = row["CurrentBrightness"];
                    if (v != null && v != DBNull.Value) _last = ClampPercent(Convert.ToInt32(v));
                    break;
                }
            }
            using (ManagementObjectSearcher s = new ManagementObjectSearcher(@"root\WMI", "SELECT * FROM WmiMonitorBrightnessMethods"))
            using (ManagementObjectCollection rows = s.Get())
            {
                foreach (ManagementObject row in rows) WmiMethods.Add(row);
            }
            if (WmiMethods.Count == 0) return false;
            _useWmi = true;
            return true;
        }
        catch
        {
            return false;
        }
    }

    static bool SetDdc(int percent)
    {
        bool any = false;
        for (int i = 0; i < Ddc.Count; i++)
        {
            DdcMonitor m = Ddc[i];
            uint val = (uint)Math.Round(m.Min + (m.Max - m.Min) * percent / 100.0);
            if (SetMonitorBrightness(m.Handle, val)) any = true;
        }
        return any;
    }

    static bool SetWmi(int percent)
    {
        bool any = false;
        for (int i = 0; i < WmiMethods.Count; i++)
        {
            try
            {
                ManagementBaseObject inParams = WmiMethods[i].GetMethodParameters("WmiSetBrightness");
                inParams["Timeout"] = (uint)1;
                inParams["Brightness"] = (byte)percent;
                WmiMethods[i].InvokeMethod("WmiSetBrightness", inParams, null);
                any = true;
            }
            catch
            {
                // 单个屏幕失败不影响重试其他屏幕
            }
        }
        return any;
    }

    static void Reply(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    static void Main()
    {
        bool ok = InitDdc();
        if (!ok) ok = InitWmi();
        if (!ok)
        {
            Reply("INIT err unsupported");
            return;
        }
        Reply("INIT ok " + _last);

        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;
            if (line == "quit") break;
            if (line == "get")
            {
                Reply("VAL " + _last);
                continue;
            }
            if (line.StartsWith("set "))
            {
                int n;
                if (!int.TryParse(line.Substring(4).Trim(), out n))
                {
                    Reply("ERR bad value");
                    continue;
                }
                n = ClampPercent(n);
                bool success = _useWmi ? SetWmi(n) : SetDdc(n);
                if (!success)
                {
                    // DDC 偶发失败时再走一遍 WMI
                    success = SetWmi(n);
                }
                if (!success)
                {
                    Reply("ERR set failed");
                    continue;
                }
                _last = n;
                Reply("VAL " + _last);
            }
        }
    }
}