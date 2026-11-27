#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

static HANDLE console_output;
static void print_console(const wchar_t *text) {
    DWORD written;
    WriteConsoleW(console_output, text, (DWORD)wcslen(text), &written, NULL);
}

static void wait_for_key(HANDLE input) {
    INPUT_RECORD event; DWORD count;
    while (ReadConsoleInputW(input, &event, 1, &count))
        if (count && event.EventType == KEY_EVENT && event.Event.KeyEvent.bKeyDown) break;
}

static int hold_debug_console(const wchar_t *target, const wchar_t *title) {
    DWORD pid = wcstoul(target, NULL, 10);
    HANDLE control = GetStdHandle(STD_INPUT_HANDLE), ready = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!pid || !AttachConsole(pid)) return 10;
    SetConsoleCtrlHandler(NULL, TRUE);
    SetConsoleTitleW(title);
    SetConsoleCP(CP_UTF8);
    SetConsoleOutputCP(CP_UTF8);
    HANDLE input = CreateFileW(L"CONIN$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
    console_output = CreateFileW(L"CONOUT$", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
    if (input == INVALID_HANDLE_VALUE || console_output == INVALID_HANDLE_VALUE) return 11;
    DWORD count;
    if (!WriteFile(ready, "1", 1, &count, NULL) || count != 1) return 12;
    char bytes[1024];
    DWORD used = 0;
    while (used < sizeof(bytes) && ReadFile(control, bytes + used, sizeof(bytes) - used, &count, NULL) && count) used += count;
    wchar_t summary[1025];
    int length = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes, used, summary, 1024);
    if (length > 0) {
        summary[length] = L'\0';
        FlushConsoleInputBuffer(input);
        print_console(summary);
        wait_for_key(input);
    }
    CloseHandle(input);
    CloseHandle(console_output);
    return 0;
}

static int publish(const wchar_t *report, const char *state, DWORD code, ULONGLONG duration, DWORD child_pid) {
    wchar_t temporary[32768];
    if (swprintf(temporary, 32768, L"%ls.tmp", report) < 0) return 0;
    char json[512];
    int length = snprintf(json, sizeof(json), "{\"state\":\"%s\",\"exitCode\":%lu,\"durationMs\":%llu,\"childPid\":%lu,\"consolePid\":%lu}", state, (unsigned long)code, (unsigned long long)duration, (unsigned long)child_pid, (unsigned long)GetCurrentProcessId());
    HANDLE file = CreateFileW(temporary, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) return 0;
    DWORD written = 0;
    BOOL ok = WriteFile(file, json, (DWORD)length, &written, NULL);
    FlushFileBuffers(file);
    CloseHandle(file);
    return ok && written == (DWORD)length && MoveFileExW(temporary, report, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR command_line, int show) {
    (void)instance; (void)previous; (void)command_line; (void)show;
    int argc = 0;
    wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argv && argc == 4 && wcscmp(argv[1], L"--debug-console") == 0) {
        int result = hold_debug_console(argv[2], argv[3]);
        LocalFree(argv);
        return result;
    }
    // Fixed positional protocol, passed as separate Node spawn arguments; never a shell command.
    if (!argv || argc != 5 || !*argv[1] || !*argv[2] || !*argv[3]) return 2;
    const wchar_t *program = argv[1], *cwd = argv[2], *report = argv[3], *title = argv[4];
    if (!AllocConsole()) { publish(report, "failed", GetLastError(), 0, 0); LocalFree(argv); return 3; }
    SetConsoleTitleW(title);
    SetConsoleCP(CP_UTF8);
    SetConsoleOutputCP(CP_UTF8);
    SECURITY_ATTRIBUTES inherit = { sizeof(SECURITY_ATTRIBUTES), NULL, TRUE };
    HANDLE input = CreateFileW(L"CONIN$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, NULL);
    console_output = CreateFileW(L"CONOUT$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, NULL);
    if (input == INVALID_HANDLE_VALUE || console_output == INVALID_HANDLE_VALUE) { publish(report, "failed", GetLastError(), 0, 0); LocalFree(argv); return 4; }
    SetStdHandle(STD_INPUT_HANDLE, input); SetStdHandle(STD_OUTPUT_HANDLE, console_output); SetStdHandle(STD_ERROR_HANDLE, console_output);
    ShowWindow(GetConsoleWindow(), SW_SHOW);
    SetForegroundWindow(GetConsoleWindow());

    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) { publish(report, "failed", GetLastError(), 0, 0); LocalFree(argv); return 5; }
    STARTUPINFOW startup = {0}; startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = input; startup.hStdOutput = console_output; startup.hStdError = console_output;
    PROCESS_INFORMATION child = {0};
    wchar_t program_command[32768];
    if(swprintf(program_command,32768,L"\"%ls\"",program)<0){publish(report,"failed",ERROR_BAD_PATHNAME,0,0);CloseHandle(job);LocalFree(argv);return 6;}
    // lpApplicationName is explicit. No cmd.exe, PowerShell, shell expansion, or source-code interpolation.
    if (!CreateProcessW(program, program_command, NULL, NULL, TRUE, CREATE_SUSPENDED, NULL, cwd, &startup, &child)) {
        DWORD error = GetLastError(); publish(report, "failed", error, 0, 0);
        print_console(L"无法启动程序。请返回 IDE 查看编译信息。\r\n"); CloseHandle(job); LocalFree(argv); return 6;
    }
    if (!AssignProcessToJobObject(job, child.hProcess)) {
        DWORD error = GetLastError(); TerminateProcess(child.hProcess, error); publish(report, "failed", error, 0, child.dwProcessId);
        CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); LocalFree(argv); return 7;
    }
    ULONGLONG start = GetTickCount64();
    if (ResumeThread(child.hThread) == (DWORD)-1 || !publish(report, "running", 0, 0, child.dwProcessId)) {
        TerminateJobObject(job, 1); CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); LocalFree(argv); return 8;
    }
    CloseHandle(child.hThread);
    WaitForSingleObject(child.hProcess, INFINITE);
    DWORD exit_code = 1; GetExitCodeProcess(child.hProcess, &exit_code);
    ULONGLONG duration = GetTickCount64() - start;
    CloseHandle(child.hProcess);
    CloseHandle(job); // Clean up any descendants when the program finishes or the console closes.
    publish(report, "done", exit_code, duration, child.dwProcessId);
    wchar_t summary[256];
    swprintf(summary, 256, L"\r\n--------------------------------\r\n程序已结束，退出码：%lu   运行用时：%llu ms\r\n按任意键关闭此窗口 . . .", (unsigned long)exit_code, (unsigned long long)duration);
    FlushConsoleInputBuffer(input);
    print_console(summary);
    wait_for_key(input);
    CloseHandle(input); CloseHandle(console_output); LocalFree(argv);
    return 0;
}
