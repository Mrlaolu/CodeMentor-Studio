// Test-only console I/O driver. Attaches to the helper PID created by the test fixture,
// without sending global keystrokes or interacting with a shell/other application.
#ifndef UNICODE
#define UNICODE
#endif
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

int wmain(int argc,wchar_t **argv) {
    if(argc!=5)return 2;
    DWORD pid=(DWORD)wcstoul(argv[1],NULL,10);
    if(!pid)return 3;
    FreeConsole();
    if(!AttachConsole(pid))return 4;
    if(wcscmp(argv[2],L"send")==0){
        HANDLE input=CreateFileW(L"CONIN$",GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,NULL,OPEN_EXISTING,0,NULL);
        if(input==INVALID_HANDLE_VALUE)return 5;
        for(size_t i=0;argv[4][i];i++){
            wchar_t value=argv[4][i]==L'\n'?L'\r':argv[4][i];
            INPUT_RECORD records[2]={0};
            for(int j=0;j<2;j++){records[j].EventType=KEY_EVENT;records[j].Event.KeyEvent.bKeyDown=j==0;records[j].Event.KeyEvent.wRepeatCount=1;records[j].Event.KeyEvent.uChar.UnicodeChar=value;records[j].Event.KeyEvent.wVirtualKeyCode=value==L'\r'?VK_RETURN:0;}
            DWORD written;if(!WriteConsoleInputW(input,records,2,&written)||written!=2)return 6;
        }
        CloseHandle(input);
    } else if(wcscmp(argv[2],L"read")==0){
        HANDLE output=CreateFileW(L"CONOUT$",GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE,NULL,OPEN_EXISTING,0,NULL);
        if(output==INVALID_HANDLE_VALUE)return 7;
        CONSOLE_SCREEN_BUFFER_INFO info;if(!GetConsoleScreenBufferInfo(output,&info))return 8;
        DWORD length=(DWORD)info.dwSize.X*(DWORD)info.dwSize.Y;
        if(length>1024*1024)length=1024*1024;
        wchar_t *text=calloc((size_t)length+1,sizeof(wchar_t));if(!text)return 9;
        DWORD count;if(!ReadConsoleOutputCharacterW(output,text,length,(COORD){0,0},&count))return 10;
        int bytes=WideCharToMultiByte(CP_UTF8,0,text,(int)count,NULL,0,NULL,NULL);
        char *utf8=malloc((size_t)bytes);if(!utf8)return 11;
        WideCharToMultiByte(CP_UTF8,0,text,(int)count,utf8,bytes,NULL,NULL);
        FILE *file=_wfopen(argv[3],L"wb");if(!file)return 12;
        fprintf(file,"visible=%d\n",IsWindowVisible(GetConsoleWindow())?1:0);fwrite(utf8,1,(size_t)bytes,file);fclose(file);
        free(text);free(utf8);CloseHandle(output);
    } else return 13;
    FreeConsole();return 0;
}
