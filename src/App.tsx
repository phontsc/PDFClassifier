/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore - Vite handles ?url suffix
import pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { 
  FolderOpen, 
  FileText, 
  Image as ImageIcon, 
  Loader2, 
  ChevronRight, 
  ChevronDown,
  Search,
  AlertCircle,
  CheckCircle2,
  FileSearch,
  RotateCcw,
  Download,
  Moon,
  Sun,
  Clock
} from 'lucide-react';
import { cn } from './lib/utils';

// Set up PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

interface PDFFile {
  name: string;
  path: string;
  folderPath: string;
  type: 'text' | 'image' | 'unknown';
  status: 'pending' | 'processing' | 'completed' | 'error';
  error?: string;
  handle?: FileSystemFileHandle;
  file?: File;
  hash?: string;
}

// Cache structure: { [hash]: 'text' | 'image' }
const CACHE_KEY = 'pdf_classifier_cache';

export default function App() {
  const [files, setFiles] = useState<PDFFile[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isClassifying, setIsClassifying] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'text' | 'image'>('all');
  const [darkMode, setDarkMode] = useState(false);
  const [estimatedTime, setEstimatedTime] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const individualFileInputRef = useRef<HTMLInputElement>(null);
  const classificationStartTime = useRef<number | null>(null);
  const processedCount = useRef(0);

  // Helper to get/set cache
  const getCache = (): Record<string, 'text' | 'image'> => {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    } catch {
      return {};
    }
  };

  const setCacheItem = (hash: string, type: 'text' | 'image') => {
    const cache = getCache();
    cache[hash] = type;
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  };

  // Compute SHA-256 hash of a file
  const computeHash = async (file: File): Promise<string> => {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  };

  const scanDirectory = async (directoryHandle: FileSystemDirectoryHandle, currentPath = '') => {
    const pdfFiles: PDFFile[] = [];
    
    // @ts-ignore - values() is part of the File System Access API
    for await (const entry of (directoryHandle as any).values()) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      
      if (entry.kind === 'file' && entry.name.toLowerCase().endsWith('.pdf')) {
        pdfFiles.push({
          name: entry.name,
          path: entryPath,
          folderPath: currentPath || '/',
          type: 'unknown',
          status: 'pending',
          handle: entry as FileSystemFileHandle
        });
      } else if (entry.kind === 'directory') {
        const subFiles = await scanDirectory(entry as FileSystemDirectoryHandle, entryPath);
        pdfFiles.push(...subFiles);
      }
    }
    return pdfFiles;
  };

  const handleSelectFolder = async () => {
    // Check if showDirectoryPicker is supported
    if ('showDirectoryPicker' in window) {
      try {
        // @ts-ignore
        const directoryHandle = await window.showDirectoryPicker();
        setIsScanning(true);
        setFiles([]);
        const foundFiles = await scanDirectory(directoryHandle);
        setFiles(foundFiles);
        setIsScanning(false);
      } catch (err) {
        console.error('Error selecting folder with showDirectoryPicker:', err);
        setIsScanning(false);
      }
    } else {
      // Fallback for browsers that don't support showDirectoryPicker (or in iframes)
      fileInputRef.current?.click();
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>, isIndividual = false) => {
    const fileList = e.target.files;
    if (!fileList) return;

    setIsScanning(true);
    const pdfFiles: PDFFile[] = [];
    const cache = getCache();

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (file.name.toLowerCase().endsWith('.pdf')) {
        const fullPath = isIndividual ? file.name : (file.webkitRelativePath || file.name);
        const pathParts = fullPath.split('/');
        const folderPath = pathParts.length > 1 ? pathParts.slice(0, -1).join('/') : '/';
        
        pdfFiles.push({
          name: file.name,
          path: fullPath,
          folderPath: folderPath,
          type: 'unknown',
          status: 'pending',
          file: file
        });
      }
    }
    setFiles(prev => isIndividual ? [...prev, ...pdfFiles] : pdfFiles);
    setIsScanning(false);
  };

  const classifyPDF = async (pdfFile: PDFFile) => {
    try {
      setFiles(prev => prev.map(f => f.path === pdfFile.path ? { ...f, status: 'processing' } : f));
      
      const file = pdfFile.file || await pdfFile.handle!.getFile();
      
      // 1. Check Hash Cache first
      const hash = await computeHash(file);
      const cache = getCache();
      
      if (cache[hash]) {
        setFiles(prev => prev.map(f => 
          f.path === pdfFile.path 
            ? { ...f, type: cache[hash], status: 'completed', hash } 
            : f
        ));
        return;
      }

      // 2. Perform Analysis if not in cache
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;
      
      let hasText = false;
      // Check first few pages to be efficient, or all pages for thoroughness
      // Usually, if a PDF has text, it's on almost every page.
      // We'll check up to 5 pages.
      const pagesToCheck = Math.min(pdf.numPages, 5);
      
      for (let i = 1; i <= pagesToCheck; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        if (textContent.items.length > 0) {
          hasText = true;
          break;
        }
      }

      const finalType = hasText ? 'text' : 'image';
      setCacheItem(hash, finalType);

      setFiles(prev => prev.map(f => 
        f.path === pdfFile.path 
          ? { ...f, type: finalType, status: 'completed', hash } 
          : f
      ));
    } catch (err) {
      console.error(`Error classifying ${pdfFile.name}:`, err);
      setFiles(prev => prev.map(f => 
        f.path === pdfFile.path 
          ? { ...f, status: 'error', error: 'Failed to process' } 
          : f
      ));
    }
  };

  const handleStartClassification = async () => {
    setIsClassifying(true);
    classificationStartTime.current = Date.now();
    processedCount.current = 0;
    
    const pendingFiles = files.filter(f => f.status === 'pending');
    const totalToProcess = pendingFiles.length;

    for (const file of pendingFiles) {
      await classifyPDF(file);
      processedCount.current += 1;
      
      // Update estimated time
      const elapsed = Date.now() - (classificationStartTime.current || Date.now());
      const avgTimePerFile = elapsed / processedCount.current;
      const remainingFiles = totalToProcess - processedCount.current;
      setEstimatedTime(Math.round((avgTimePerFile * remainingFiles) / 1000));
    }
    
    setIsClassifying(false);
    setEstimatedTime(null);
    classificationStartTime.current = null;
  };

  const formatTime = (seconds: number) => {
    if (seconds < 60) return `${seconds}s`;
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}m ${secs}s`;
  };

  const handleReset = () => {
    setFiles([]);
    localStorage.removeItem(CACHE_KEY);
  };

  const handleExportCSV = () => {
    const classifiedFiles = files.filter(f => f.status === 'completed');
    if (classifiedFiles.length === 0) return;

    const csvContent = [
      ['Filename', 'Folder Path', 'Full Path', 'Classification', 'Hash'],
      ...classifiedFiles.map(f => [
        f.name,
        f.folderPath,
        f.path,
        f.type === 'text' ? 'Text Based' : 'Image Only',
        f.hash || ''
      ])
    ]
      .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `pdf_classification_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const filteredFiles = files.filter(f => {
    const matchesSearch = f.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
                         f.path.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFilter = filter === 'all' || f.type === filter;
    return matchesSearch && matchesFilter;
  });

  const stats = {
    total: files.length,
    text: files.filter(f => f.type === 'text').length,
    image: files.filter(f => f.type === 'image').length,
    pending: files.filter(f => f.status === 'pending' || f.status === 'processing').length,
    error: files.filter(f => f.status === 'error').length
  };

  return (
    <div className={cn(
      "min-h-screen font-sans selection:bg-blue-500 selection:text-white transition-colors duration-300",
      darkMode ? "bg-[#0A0A0A] text-[#F5F5F4] dark" : "bg-[#F5F5F4] text-[#141414]"
    )}>
      {/* Header */}
      <header className={cn(
        "border-b backdrop-blur-md sticky top-0 z-10 transition-colors duration-300",
        darkMode ? "border-white/10 bg-black/50" : "border-[#141414]/10 bg-white/50"
      )}>
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={cn(
              "w-10 h-10 rounded-xl flex items-center justify-center transition-colors",
              darkMode ? "bg-white text-black" : "bg-[#141414] text-white"
            )}>
              <FileSearch size={20} />
            </div>
            <div>
              <h1 className="font-semibold text-lg tracking-tight">PDF Classifier</h1>
              <p className="text-[10px] uppercase tracking-widest opacity-50 font-mono">Layer Analysis Tool</p>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
            <button
              onClick={() => setDarkMode(!darkMode)}
              className={cn(
                "p-2 rounded-full transition-all",
                darkMode ? "bg-white/10 text-yellow-400 hover:bg-white/20" : "bg-black/5 text-blue-600 hover:bg-black/10"
              )}
            >
              {darkMode ? <Sun size={18} /> : <Moon size={18} />}
            </button>

            {files.length > 0 && (
              <>
                <button
                  onClick={handleReset}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 border rounded-full text-sm font-medium transition-all",
                    darkMode ? "border-rose-500/30 text-rose-400 hover:bg-rose-500/10" : "border-rose-200 text-rose-600 hover:bg-rose-50"
                  )}
                  title="Clear all files and cache"
                >
                  <RotateCcw size={16} />
                  Reset
                </button>
                <button
                  onClick={handleExportCSV}
                  disabled={stats.text + stats.image === 0}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 border rounded-full text-sm font-medium transition-all disabled:opacity-50",
                    darkMode ? "border-blue-500/30 text-blue-400 hover:bg-blue-500/10" : "border-blue-200 text-blue-600 hover:bg-blue-50"
                  )}
                >
                  <Download size={16} />
                  Export CSV
                </button>
              </>
            )}
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => handleFileInputChange(e)}
              // @ts-ignore
              webkitdirectory=""
              directory=""
              multiple
              className="hidden"
            />
            <input
              type="file"
              ref={individualFileInputRef}
              onChange={(e) => handleFileInputChange(e, true)}
              accept=".pdf"
              multiple
              className="hidden"
            />
            <button
              onClick={() => individualFileInputRef.current?.click()}
              disabled={isScanning || isClassifying}
              className={cn(
                "flex items-center gap-2 px-4 py-2 border rounded-full text-sm font-medium transition-all disabled:opacity-50",
                darkMode ? "bg-white/5 border-white/10 hover:bg-white/10" : "bg-white border-[#141414]/10 hover:bg-[#F5F5F4]"
              )}
            >
              <FileText size={16} />
              Upload Files
            </button>
            <button
              onClick={handleSelectFolder}
              disabled={isScanning || isClassifying}
              className={cn(
                "flex items-center gap-2 px-4 py-2 border rounded-full text-sm font-medium transition-all disabled:opacity-50",
                darkMode ? "bg-white/5 border-white/10 hover:bg-white/10" : "bg-white border-[#141414]/10 hover:bg-[#F5F5F4]"
              )}
            >
              <FolderOpen size={16} />
              Select Folder
            </button>
            {files.length > 0 && stats.pending > 0 && (
              <button
                onClick={handleStartClassification}
                disabled={isClassifying}
                className={cn(
                  "flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium transition-all disabled:opacity-50 shadow-lg",
                  darkMode ? "bg-blue-600 text-white hover:bg-blue-500" : "bg-[#141414] text-white hover:bg-[#141414]/90"
                )}
              >
                {isClassifying ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                {isClassifying ? 'Classifying...' : 'Start Classification'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* Estimated Time Banner */}
        {isClassifying && estimatedTime !== null && (
          <div className={cn(
            "mb-6 p-4 rounded-2xl flex items-center justify-between animate-pulse transition-colors",
            darkMode ? "bg-blue-900/20 border border-blue-500/30 text-blue-300" : "bg-blue-50 border border-blue-100 text-blue-700"
          )}>
            <div className="flex items-center gap-3">
              <Clock size={20} />
              <div>
                <p className="text-sm font-semibold">Classification in Progress</p>
                <p className="text-xs opacity-80">Estimated time remaining: {formatTime(estimatedTime)}</p>
              </div>
            </div>
            <div className="text-xs font-mono font-bold">
              {processedCount.current} / {files.filter(f => f.status === 'pending' || f.status === 'processing' || f.status === 'completed').length}
            </div>
          </div>
        )}

        {/* Privacy Banner */}
        <div className={cn(
          "mb-8 p-4 rounded-2xl flex items-center gap-4 transition-colors",
          darkMode ? "bg-emerald-900/20 border border-emerald-500/30 text-emerald-300" : "bg-emerald-50 border border-emerald-100 text-emerald-700"
        )}>
          <div className={cn(
            "w-10 h-10 rounded-full flex items-center justify-center",
            darkMode ? "bg-emerald-500/20 text-emerald-400" : "bg-emerald-500/10 text-emerald-600"
          )}>
            <CheckCircle2 size={20} />
          </div>
          <div>
            <h3 className="text-sm font-semibold">Privacy Guaranteed</h3>
            <p className="text-xs opacity-80">
              Files are processed locally in your browser. No data is uploaded to any server. 
              We use file hashes to cache results locally on your device for faster repeated scans.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
          {[
            { label: 'Total Files', value: stats.total, icon: FileText, color: darkMode ? 'text-blue-400' : 'text-blue-600' },
            { label: 'Text Based', value: stats.text, icon: FileText, color: darkMode ? 'text-emerald-400' : 'text-emerald-600' },
            { label: 'Image Only', value: stats.image, icon: ImageIcon, color: darkMode ? 'text-orange-400' : 'text-orange-600' },
            { label: 'Pending/Errors', value: stats.pending + stats.error, icon: AlertCircle, color: darkMode ? 'text-rose-400' : 'text-rose-600' },
          ].map((stat, i) => (
            <div key={i} className={cn(
              "p-6 rounded-2xl border shadow-sm transition-colors",
              darkMode ? "bg-white/5 border-white/10" : "bg-white border-[#141414]/5"
            )}>
              <div className="flex items-center justify-between mb-2">
                <stat.icon size={20} className={stat.color} />
                <span className="text-2xl font-semibold">{stat.value}</span>
              </div>
              <p className="text-xs font-medium uppercase tracking-wider opacity-40">{stat.label}</p>
            </div>
          ))}
        </div>

        {/* Controls */}
        <div className="flex flex-col md:flex-row gap-4 mb-6">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 opacity-30" size={18} />
            <input
              type="text"
              placeholder="Search files or paths..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={cn(
                "w-full pl-12 pr-4 py-3 border rounded-2xl focus:outline-none focus:ring-2 transition-all",
                darkMode 
                  ? "bg-white/5 border-white/10 focus:ring-white/5 text-white placeholder:text-white/20" 
                  : "bg-white border-[#141414]/10 focus:ring-[#141414]/5 text-[#141414]"
              )}
            />
          </div>
          <div className={cn(
            "flex p-1 rounded-2xl border transition-colors",
            darkMode ? "bg-white/5 border-white/10" : "bg-white border-[#141414]/10"
          )}>
            {(['all', 'text', 'image'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setFilter(t)}
                className={cn(
                  "px-6 py-2 rounded-xl text-sm font-medium transition-all capitalize",
                  filter === t 
                    ? (darkMode ? "bg-white text-black" : "bg-[#141414] text-white") 
                    : (darkMode ? "hover:bg-white/10 text-white/60" : "hover:bg-[#F5F5F4] opacity-60")
                )}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {/* File List */}
        <div className={cn(
          "rounded-3xl border overflow-hidden shadow-sm transition-colors",
          darkMode ? "bg-white/5 border-white/10" : "bg-white border-[#141414]/10"
        )}>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className={cn(
                  "border-b transition-colors",
                  darkMode ? "border-white/5 bg-white/5" : "border-[#141414]/5 bg-[#F5F5F4]/50"
                )}>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">Status</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">File Name</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">Folder Path</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40 text-right">Result</th>
                </tr>
              </thead>
              <tbody className={cn(
                "divide-y transition-colors",
                darkMode ? "divide-white/5" : "divide-[#141414]/5"
              )}>
                {filteredFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-20 text-center opacity-40">
                      <div className="flex flex-col items-center gap-3">
                        <FileSearch size={48} strokeWidth={1} />
                        <p className="text-sm font-medium">No PDF files found. Select a folder to start.</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredFiles.map((file) => (
                    <tr key={file.path} className={cn(
                      "group transition-colors",
                      darkMode ? "hover:bg-white/5" : "hover:bg-[#F5F5F4]/50"
                    )}>
                      <td className="px-6 py-4">
                        {file.status === 'processing' ? (
                          <Loader2 size={18} className="animate-spin text-blue-500" />
                        ) : file.status === 'completed' ? (
                          <CheckCircle2 size={18} className="text-emerald-500" />
                        ) : file.status === 'error' ? (
                          <AlertCircle size={18} className="text-rose-500" />
                        ) : (
                          <div className={cn(
                            "w-[18px] h-[18px] rounded-full border-2",
                            darkMode ? "border-white/10" : "border-[#141414]/10"
                          )} />
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <FileText size={18} className="opacity-40" />
                          <span className="text-sm font-medium">{file.name}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-xs font-mono opacity-40 truncate max-w-xs block">
                          {file.folderPath}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        {file.type === 'text' ? (
                          <span className={cn(
                            "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border",
                            darkMode 
                              ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" 
                              : "bg-emerald-50 text-emerald-700 border-emerald-100"
                          )}>
                            <FileText size={10} />
                            Text Based
                          </span>
                        ) : file.type === 'image' ? (
                          <span className={cn(
                            "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border",
                            darkMode 
                              ? "bg-orange-500/10 text-orange-400 border-orange-500/20" 
                              : "bg-orange-50 text-orange-700 border-orange-100"
                          )}>
                            <ImageIcon size={10} />
                            Image Only
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold uppercase tracking-widest opacity-20">
                            Unclassified
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className={cn(
        "max-w-7xl mx-auto px-6 py-12 border-t transition-colors",
        darkMode ? "border-white/5" : "border-[#141414]/5"
      )}>
        <div className="flex flex-col md:flex-row justify-between items-center gap-6">
          <p className="text-xs opacity-40 font-medium">
            &copy; 2024 PDF Classifier. Built with precision for document analysis.
          </p>
          <div className="flex items-center gap-6">
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Documentation</a>
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Privacy</a>
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Terms</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
